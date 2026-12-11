import gzip
import json
import struct
import tempfile
import unittest
import sys
from pathlib import Path
sys.path.insert(0,str(Path(__file__).resolve().parents[1]))
from blueprint import read_blueprint, transformed, materials, varints


def string(s):
    b=s.encode(); return struct.pack('>H',len(b))+b


def value(t,v):
    if t==2: return struct.pack('>h',v)
    if t==3: return struct.pack('>i',v)
    if t==7: return struct.pack('>i',len(v))+v
    if t==8: return string(v)
    if t==9:
        kind,rows=v
        return bytes([kind])+struct.pack('>i',len(rows))+b''.join(value(kind,row) for row in rows)
    if t==10: return b''.join(bytes([kind])+string(key)+value(kind,row) for key,(kind,row) in v.items())+b'\0'
    if t==11: return struct.pack('>i',len(v))+b''.join(struct.pack('>i',n) for n in v)
    if t==12: return struct.pack('>i',len(v))+b''.join(struct.pack('>q',n) for n in v)
    raise ValueError(t)


class BlueprintTests(unittest.TestCase):
    def fixture(self,root):
        with tempfile.TemporaryDirectory() as d:
            path=Path(d)/'fixture.nbt'
            path.write_bytes(gzip.compress(b'\x0a\0\0'+value(10,root)))
            return read_blueprint(path)

    def sponge(self,version):
        base={'Version':(3,version),'Width':(2,2),'Height':(2,1),'Length':(2,1),'Offset':(11,[3,0,-2])}
        palette=(10,{'minecraft:air':(3,0),'minecraft:stone':(3,1)})
        if version==2: base.update(Palette=palette,BlockData=(7,b'\x01\0')); return base
        base['Blocks']=(10,{'Palette':palette,'Data':(7,b'\x01\0')}); return {'Schematic':(10,base)}

    def test_sponge_v2(self):
        self.assertEqual(self.fixture(self.sponge(2))['blocks'],[{'point':[3,0,-2],'item':'stone'}])

    def test_sponge_v3(self):
        self.assertEqual(self.fixture(self.sponge(3))['blocks'],[{'point':[3,0,-2],'item':'stone'}])

    def test_structure(self):
        root={'size':(9,(3,[1,1,1])),'palette':(9,(10,[{'Name':(8,'minecraft:stone')}])),'blocks':(9,(10,[{'pos':(9,(3,[0,0,0])),'state':(3,0)}]))}
        self.assertEqual(self.fixture(root)['blocks'][0]['item'],'stone')

    def test_litematica_non_air_index_zero(self):
        region={'Position':(10,{k:(3,0) for k in 'xyz'}),'Size':(10,{k:(3,1) for k in 'xyz'}),'BlockStatePalette':(9,(10,[{'Name':(8,'minecraft:stone')}])),'BlockStates':(12,[0])}
        self.assertEqual(self.fixture({'Regions':(10,{'a':(10,region)})})['blocks'][0]['item'],'stone')

    def test_transform(self):
        rows=[{'point':[2,1,3],'item':'stone'}]
        self.assertEqual(transformed(rows,90,'left_right')[0]['point'],[3,1,2]); self.assertEqual(materials(rows),{'stone':1})

    def test_varints(self):
        self.assertEqual(list(varints(bytes([128,1]),1)),[128])
        for data in (b'\x80', b'\x00\x00'):
            with self.assertRaises(ValueError): list(varints(data,1))

    def test_stateful_report(self):
        root=self.sponge(2); root['Palette']=(10,{'minecraft:air':(3,0),'minecraft:oak_log[axis=x]':(3,1)})
        self.assertEqual(self.fixture(root)['unsupported'],{'oak_log':1})

    def test_json_duplicate(self):
        with tempfile.TemporaryDirectory() as d:
            path=Path(d)/'b.json'; row={'point':[0,0,0],'item':'stone'}
            path.write_text(json.dumps({'blocks':[row,row]}))
            with self.assertRaises(ValueError): read_blueprint(path)

if __name__=='__main__': unittest.main()
