import gzip
import io
import json
import struct
import re
from collections import Counter
from pathlib import Path


class Nbt:
    def __init__(self, data):
        self.file = io.BytesIO(data)
        self.budget = 1000000

    def read(self, n):
        data = self.file.read(n)
        if len(data) != n:
            raise ValueError('Truncated NBT')
        return data

    def number(self, fmt):
        return struct.unpack('>' + fmt, self.read(struct.calcsize(fmt)))[0]

    def string(self):
        return self.read(self.number('H')).decode('utf-8')

    def size(self):
        size = self.number('i')
        if not 0 <= size <= 1000000:
            raise ValueError('NBT collection too large')
        return size

    def value(self, tag, depth=0):
        self.budget -= 1
        if self.budget < 0 or depth > 32:
            raise ValueError('NBT too complex')
        if tag in (1, 2, 3, 4, 5, 6):
            return self.number('bhiqfd'[tag-1])
        if tag == 8:
            return self.string()
        if tag == 7:
            return self.read(self.size())
        if tag in (11, 12):
            return [self.number('i' if tag == 11 else 'q') for _ in range(self.size())]
        if tag == 9:
            inner = self.number('B')
            return [self.value(inner, depth+1) for _ in range(self.size())]
        if tag == 10:
            result = {}
            while (kind := self.number('B')) != 0:
                key = self.string()
                if key in result:
                    raise ValueError('Duplicate NBT key')
                result[key] = self.value(kind, depth+1)
            return result
        raise ValueError('Unsupported NBT tag')

    def root(self):
        if self.number('B') != 10:
            raise ValueError('Expected compound')
        self.string()
        return self.value(10)


MAX_CELLS = 1_000_000
MAX_BLOCKS = 100_000
BATCH_SIZE = 4096
AIR = {'air', 'cave_air', 'void_air', 'structure_void'}
UNPLACEABLE = {'water', 'lava', 'fire', 'soul_fire', 'bubble_column', 'piston_head',
               'moving_piston', 'nether_portal', 'end_portal', 'end_gateway', 'light', 'barrier'}


def position(value):
    if not isinstance(value, (list, tuple)) or len(value) != 3 or any(type(n) is not int or abs(n) > 4096 for n in value):
        raise ValueError('Invalid relative position')
    return tuple(value)


def state(tag):
    if isinstance(tag, str):
        name, sep, props = tag.partition('[')
        properties = props if sep else ''
    else:
        name = tag['Name']
        properties = tag.get('Properties')
    if not isinstance(name, str) or not name.startswith('minecraft:'):
        raise ValueError('Only vanilla Minecraft blocks are supported')
    return name[10:], properties


def dimensions(values):
    if len(values) != 3 or any(type(n) is not int or not 1 <= n <= MAX_CELLS for n in values):
        raise ValueError('Invalid dimensions')
    w, h, l = values
    if w*h*l > MAX_CELLS:
        raise ValueError('Schematic exceeds one million cells')
    return w, h, l


def varints(data, count):
    cursor = 0
    for _ in range(count):
        value = 0
        for shift in range(0, 35, 7):
            if cursor >= len(data):
                raise ValueError('Truncated Sponge block data')
            byte = data[cursor]
            cursor += 1
            value |= (byte & 127) << shift
            if not byte & 128:
                if value > 0x7fffffff:
                    raise ValueError('Invalid palette index')
                yield value
                break
        else:
            raise ValueError('Invalid palette varint')
    if cursor != len(data):
        raise ValueError('Extra Sponge block data')


def read_blueprint(path):
    path = Path(path)
    if path.stat().st_size > 16_000_000:
        raise ValueError('File exceeds 16 MB')
    blocks = []
    seen = set()
    unsupported = Counter()

    def add(point, entry):
        name, properties = entry
        point = position(point)
        if name in AIR:
            return
        if point in seen:
            raise ValueError('Overlapping block positions')
        seen.add(point)
        if len(seen) > MAX_BLOCKS:
            raise ValueError('Plan exceeds 100000 non-air blocks')
        if not re.fullmatch(r'[a-z0-9_]{1,80}', name):
            raise ValueError('Invalid block name')
        if properties or name in UNPLACEABLE:
            unsupported[name] += 1
            return
        blocks.append({'point': list(point), 'item': name})

    if path.suffix.lower() == '.json':
        root = json.loads(path.read_text(encoding='utf-8'))
        rows = root.get('blocks') if isinstance(root, dict) else None
        if not isinstance(rows, list) or not 1 <= len(rows) <= MAX_BLOCKS:
            raise ValueError('Expected 1–100000 blocks')
        for row in rows:
            name = row['item']
            add(row['point'], (name.removeprefix('minecraft:'), row.get('properties') or row.get('Properties')))
        fmt = 'JSON'
    else:
        with path.open('rb') as f:
            compressed = f.read(2) == b'\x1f\x8b'
        opener = gzip.open if compressed else open
        with opener(path, 'rb') as f:
            data = f.read(32_000_001)
        if len(data) > 32_000_000:
            raise ValueError('Expanded NBT exceeds 32 MB')
        root = Nbt(data).root()
        if 'Regions' in root:
            fmt = 'Litematica'
            scanned = 0
            for region in root['Regions'].values():
                if any(region.get(key) for key in ('TileEntities', 'Entities', 'PendingBlockTicks', 'PendingFluidTicks')):
                    raise ValueError('Entities and pending ticks are not supported')
                pos = [region['Position'][a] for a in 'xyz']
                sizes = [region['Size'][a] for a in 'xyz']
                w, h, l = dimensions([abs(n) for n in sizes])
                volume = w*h*l
                scanned += volume
                if scanned > MAX_CELLS:
                    raise ValueError('Combined regions exceed one million cells')
                low = [p + min(0, s+1) for p, s in zip(pos, sizes)]
                palette = [state(tag) for tag in region['BlockStatePalette']]
                longs = [v & ((1<<64)-1) for v in region['BlockStates']]
                bits = max(2, (len(palette)-1).bit_length())
                if not palette or len(palette)>65536 or len(longs) != (volume*bits+63)//64:
                    raise ValueError('Invalid packed states')
                for i in range(volume):
                    word, shift = divmod(i*bits, 64)
                    value = longs[word] >> shift
                    if shift+bits>64:
                        value |= longs[word+1] << (64-shift)
                    idx = value & ((1<<bits)-1)
                    if idx >= len(palette):
                        raise ValueError('Invalid palette index')
                    add((low[0]+i%w, low[1]+i//(w*l), low[2]+i//w%l), palette[idx])
        elif 'Schematic' in root or 'BlockData' in root:
            s = root.get('Schematic', root)
            if s.get('Version') not in (2, 3):
                raise ValueError('Expected Sponge version 2 or 3')
            fmt = f"Sponge v{s['Version']}"
            w, h, l = dimensions([s[key] for key in ('Width','Height','Length')])
            section = s['Blocks'] if s['Version'] == 3 else s
            if any(s.get(key) or section.get(key) for key in ('BlockEntities','Entities','TileEntities')):
                raise ValueError('Entities and block entities are not supported')
            palette = {}
            for name, idx in section['Palette'].items():
                if type(idx) is not int or idx < 0 or idx in palette:
                    raise ValueError('Invalid Sponge palette')
                palette[idx] = state(name)
            offset = position(s.get('Offset', [0,0,0]))
            for i, idx in enumerate(varints(section['Data' if s['Version']==3 else 'BlockData'], w*h*l)):
                if idx not in palette:
                    raise ValueError('Unknown Sponge palette index')
                add((offset[0]+i%w, offset[1]+i//(w*l), offset[2]+i//w%l), palette[idx])
        elif 'blocks' in root and ('palette' in root or 'palettes' in root):
            fmt = 'Vanilla structure'
            if root.get('entities'):
                raise ValueError('Entities are not supported')
            w,h,l = dimensions(root['size'])
            if 'palette' not in root and len(root['palettes']) != 1:
                raise ValueError('Multiple alternative palettes are not supported')
            palette = [state(tag) for tag in (root['palette'] if 'palette' in root else root['palettes'][0])]
            for row in root['blocks']:
                p = position(row['pos'])
                idx = row['state']
                if row.get('nbt') or any(not 0 <= n < d for n,d in zip(p,(w,h,l))) or type(idx) is not int or not 0 <= idx < len(palette):
                    raise ValueError('Invalid structure block or block entity')
                add(p, palette[idx])
        else:
            raise ValueError('Unknown schematic format')
    if not seen:
        raise ValueError('Empty blueprint')
    return {'format': fmt, 'blocks': blocks, 'unsupported': dict(unsupported)}


def transformed(blocks, rotation=0, mirror='none'):
    if rotation not in (0,90,180,270) or mirror not in ('none','left_right','front_back'):
        raise ValueError('Invalid rotation or mirror')
    result = []
    for block in blocks:
        x,y,z = position(block['point'])
        if mirror == 'left_right':
            z = -z
        elif mirror == 'front_back':
            x = -x
        for _ in range(rotation//90):
            x,z = -z,x
        result.append({'point':[x,y,z], 'item':block['item']})
    return sorted(result, key=lambda b:(b['point'][1], b['point'][0], b['point'][2] if b['point'][0]%2==0 else -b['point'][2]))


def materials(blocks):
    return Counter(block['item'] for block in blocks)


def load_blueprint(path):
    plan = read_blueprint(path)
    if plan['unsupported']:
        raise ValueError('Unsupported block states: ' + ', '.join(plan['unsupported']))
    if not 1 <= len(plan['blocks']) <= BATCH_SIZE:
        raise ValueError('Maximum 4096 blocks per job')
    return transformed(plan['blocks'])
