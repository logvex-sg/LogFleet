import os
import sys
import tempfile
import time
import tkinter as tk
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
from desktop import App
from unittest.mock import patch
import json
from tkinter import ttk


def wait_for(root, condition, timeout=5):
    until = time.monotonic() + timeout
    while time.monotonic() < until:
        root.update()
        if condition():
            return
        time.sleep(0.02)
    raise AssertionError('Timed out waiting for desktop state')


def main():
    with tempfile.TemporaryDirectory() as directory:
        os.environ['BLOCKFLEET_HOME'] = directory
        os.environ['BLOCKFLEET_MONITOR_LOG'] = str(Path(directory) / 'monitor.jsonl')
        root = tk.Tk()
        app = App(root)
        try:
            for name in ('TestBot', 'SecondBot'):
                app.send('add', name=name, host='localhost', port=25565,
                         auth='offline', version='auto')
            wait_for(root, lambda: len(app.rows) == 2)
            app.search.set('Second')
            wait_for(root, lambda: app.selected() == 'SecondBot')
            assert len(app.tree.get_children()) == 1
            app.account_filter.set('Online')
            assert not app.tree.get_children()
            assert not app.selected()
            app.account_filter.set('All accounts')
            app.search.set('')
            wait_for(root, lambda: len(app.tree.get_children()) == 2)
            assert str(app.buttons['connect']['state']) == 'normal'
            assert app.controller_ready
            assert 'localhost:25565' in app.network_detail.get()
            assert 'offline' in app.network_detail.get()
            app.action_status.set('Test status')
            app.refresh(list(app.rows.values()))
            assert app.action_status.get() == 'Test status'
            root.geometry('1100x650')
            root.update()
            assert app.tabs.winfo_width() > 350
            assert app.output.winfo_ismapped()
            app.auto_scroll.set(False)
            app.log('Test event')
            assert 'Test event' in app.output.get('1.0', 'end')
            app.clear_log()
            assert not app.output.get('1.0', 'end').strip()
            app.render_telemetry({'health': 18, 'food': 16, 'ping': 30,
                                  'dimension': 'overworld', 'flying': False,
                                  'position': [0, 64, 0], 'items': [], 'terrain': []})
            assert int(float(app.health_bar['value'])) == 18
            blueprint = Path(directory) / 'test.json'
            blueprint.write_text(json.dumps({'blocks':[{'point':[0,0,0],'item':'stone'}]}))
            with patch('desktop.filedialog.askopenfilename', return_value=str(blueprint)):
                app.blueprint_dialog(app.selected())
            root.update()
            dialog = next(w for w in root.winfo_children() if isinstance(w,tk.Toplevel) and w.title().startswith('Construction'))
            def children(widget):
                for child in widget.winfo_children():
                    yield child
                    yield from children(child)
            widgets = list(children(dialog))
            tree = next(w for w in widgets if isinstance(w,ttk.Treeview))
            assert tree.item(tree.get_children()[0],'values') == ('stone','1')
            fields = [w for w in widgets if isinstance(w,ttk.Entry) and not isinstance(w,ttk.Combobox)]
            fields[0].insert(0,'0 64 0')
            next(w for w in widgets if isinstance(w,ttk.Checkbutton)).invoke()
            next(w for w in widgets if isinstance(w,ttk.Button) and w['text']=='Queue batch').invoke()
            wait_for(root,lambda:any(r['total']==1 for r in app.workforce_rows.values()))
            app.send('roles-set', name=app.selected(), capabilities=['builder'])
            wait_for(root,lambda:'builder' in app.rows[app.selected()].get('capabilities', []))
            with patch('desktop.filedialog.askopenfilename', return_value=str(blueprint)):
                app.blueprint_dialog(app.selected())
            root.update()
            dialog = next(w for w in root.winfo_children() if isinstance(w,tk.Toplevel) and w.title().startswith('Construction'))
            widgets = list(children(dialog))
            fields = [w for w in widgets if isinstance(w,ttk.Entry) and not isinstance(w,ttk.Combobox)]
            fields[0].insert(0,'0 64 0')
            next(w for w in widgets if isinstance(w,ttk.Checkbutton)).invoke()
            next(w for w in widgets if isinstance(w,ttk.Button) and w['text']=='Create mission').invoke()
            wait_for(root,lambda:any(m['tasks'][0]['total']==1 for m in app.mission_rows.values()))
            app.storage_label.set('Reserve')
            app.storage_point.set('0 64 1')
            app.add_storage()
            wait_for(root,lambda:len(app.storage_source_combo['values'])==1)
            app.storage_label.set('Build Site')
            app.storage_point.set('10 64 10')
            app.add_storage()
            wait_for(root,lambda:len(app.storage_source_combo['values'])==2)
            app.storage_source.set('Reserve')
            app.storage_destination.set('Build Site')
            app.storage_item.set('stone')
            app.storage_count.set('4')
            app.request_materials()
            wait_for(root,lambda:len(app.warehouse_rows)==1)
            assert next(iter(app.warehouse_rows.values()))['state']=='queued'
            app.send('roles-set', name='TestBot', capabilities=['supply'])
            wait_for(root,lambda:'supply' in app.rows['TestBot'].get('capabilities', []))
            app.tree.selection_set(('TestBot','SecondBot'))
            with patch('desktop.filedialog.askopenfilename', return_value=str(blueprint)):
                app.blueprint_dialog('SecondBot')
            root.update()
            dialog = next(w for w in root.winfo_children() if isinstance(w,tk.Toplevel) and w.title().startswith('Construction'))
            widgets = list(children(dialog))
            fields = [w for w in widgets if isinstance(w,ttk.Entry) and not isinstance(w,ttk.Combobox)]
            fields[0].insert(0,'0 64 0')
            fields[1].insert(0,'10 64 10')
            next(w for w in widgets if isinstance(w,ttk.Combobox) and 'Reserve' in w['values']).set('Reserve')
            next(w for w in widgets if isinstance(w,ttk.Checkbutton)).invoke()
            next(w for w in widgets if isinstance(w,ttk.Button) and w['text']=='Create mission').invoke()
            wait_for(root,lambda:any(len(m['tasks'])==3 and m['tasks'][0].get('delivery') for m in app.mission_rows.values()))
            delivered = next(m for m in app.mission_rows.values() if len(m['tasks'])==3 and m['tasks'][0].get('delivery'))
            assert delivered['tasks'][0]['delivery']['item']=='stone'
            assert delivered['tasks'][1]['dependencies']==[delivered['tasks'][0]['id']]
            assert delivered['tasks'][2]['dependencies']==[delivered['tasks'][1]['id']]
            app.mission_tree.selection_set(delivered['id'])
            report = Path(directory) / 'mission-report.txt'
            with patch('desktop.filedialog.asksaveasfilename', return_value=str(report)):
                app.export_mission_report()
            assert 'stone 1 from Reserve to Build Site' in report.read_text()
            assert 'verify-1: queued' in report.read_text()
            template = Path(__file__).resolve().parents[1] / 'examples' / 'survey-and-deliver.json'
            with patch('desktop.filedialog.askopenfilename', return_value=str(template)):
                app.load_mission_template()
            assert len(app.mission_tasks) == 2
            app.show_verification({'state':'offline','auth':'offline','reason':'Verification required','code':None})
            root.update()
            verification = next(w for w in root.winfo_children() if isinstance(w,tk.Toplevel) and w.title()=='Manual verification')
            assert any('Verification required' in w['text'] for w in children(verification) if isinstance(w,ttk.Label))
            verification.destroy()
            app.emergency_stop()
            assert 'Stop requested' in app.output.get('1.0', 'end')
            app.monitor_file.write('x' * 5_000_000)
            app.monitor('rotation-test', state='ok')
            assert (Path(directory) / 'monitor.jsonl.1').exists()
            assert 'rotation-test' in (Path(directory) / 'monitor.jsonl').read_text()
        finally:
            app.close()
        print('Desktop smoke test passed')


if __name__ == '__main__':
    main()
