import json
import os
import queue
import random
import time
import subprocess
import threading
import tkinter as tk
import webbrowser
from pathlib import Path
from tkinter import filedialog, messagebox, simpledialog, ttk

from blueprint import read_blueprint, transformed, materials, BATCH_SIZE


class App:
    def __init__(self, root):
        self.root = root
        self.events = queue.Queue()
        self.counter = 0
        self.rows = {}
        self.pending_list = None
        self.pending_telemetry = None
        self.selection_revision = 0
        self.chat_requests = {}
        self.controller_ready = False
        self.last_telemetry = 0
        self.add_requests = {}
        self.job_requests = {}
        self.pending_workforce = None
        self.workforce_rows = {}
        self.last_workforce = 0
        self.pending_warehouse = None
        self.last_warehouse = 0
        self.warehouse_rows = {}
        self.storage_locations = []
        self.pending_missions = None
        self.last_missions = 0
        self.mission_rows = {}
        self.mission_tasks = []
        self.closed = False
        self.buttons = {}
        self.monitor_states = {}
        self.monitor_file = None
        self.monitor_path = os.environ.get('BLOCKFLEET_MONITOR_LOG')
        if self.monitor_path:
            self.monitor_file = os.fdopen(os.open(self.monitor_path, os.O_WRONLY | os.O_CREAT | os.O_APPEND, 0o600), 'a', buffering=1)
            os.chmod(self.monitor_path, 0o600)
            self.monitor('desktop', state='started')
        root.title('BlockFleet 0.40.0 · Fleet Operations')
        root.geometry(f'{min(1380, root.winfo_screenwidth())}x{min(820, root.winfo_screenheight())}')
        root.minsize(1100, 650)
        root.protocol('WM_DELETE_WINDOW', self.close)
        self.build()
        self.process = subprocess.Popen(
            ['node', 'src/desktop.js'], cwd=Path(__file__).resolve().parent,
            stdin=subprocess.PIPE, stdout=subprocess.PIPE, stderr=subprocess.PIPE,
            text=True, encoding='utf-8', errors='replace', bufsize=1,
        )
        threading.Thread(target=self.read, args=(self.process.stdout,), daemon=True).start()
        threading.Thread(target=self.read, args=(self.process.stderr,), daemon=True).start()
        root.after(100, self.poll)

    def build(self):
        style = ttk.Style(self.root)
        style.theme_use('clam')
        bg, panel, field, fg, muted = '#0c0b10', '#16151d', '#20202b', '#f3eff5', '#a5a2b3'
        self.root.configure(bg=bg)
        style.configure('.', background=panel, foreground=fg, fieldbackground=field,
                        bordercolor='#36313e', lightcolor=panel, darkcolor=panel,
                        selectbackground='#ff4fa6', selectforeground=fg)
        style.configure('TFrame', background=panel)
        style.configure('TLabel', background=panel, foreground=fg)
        style.configure('TButton', background=field, foreground=fg, padding=(7, 5))
        style.map('TButton', background=[('active', '#343947'), ('disabled', panel)],
                  foreground=[('disabled', '#666d7c')])
        style.configure('Primary.TButton', background='#ff4fa6', foreground='#171019')
        style.map('Primary.TButton', background=[('active', '#ff73b7'), ('disabled', panel)])
        style.configure('Stop.TButton', background='#e64e67', foreground='white')
        style.map('Stop.TButton', background=[('active', '#fb667d'), ('disabled', panel)])
        style.configure('Title.TLabel', foreground='#ff5cab', font=('TkDefaultFont', 19, 'bold'))
        style.configure('Summary.TLabel', foreground='#b9b5c5', font=('TkDefaultFont', 11, 'bold'))
        style.configure('Muted.TLabel', foreground=muted)
        style.configure('Treeview', background=field, fieldbackground=field, foreground=fg, rowheight=34)
        style.configure('Treeview.Heading', background=panel, foreground=muted, padding=5)
        style.map('Treeview', background=[('selected', '#ff4fa6')], foreground=[('selected', 'white')])
        style.configure('TNotebook', background=panel, borderwidth=0)
        style.configure('TNotebook.Tab', padding=(4, 6), background=field, foreground=muted)
        style.map('TNotebook.Tab', background=[('selected', '#ff4fa6')], foreground=[('selected', '#171019')])
        style.configure('TLabelframe', background=panel, bordercolor='#36313e')
        style.configure('TLabelframe.Label', background=panel, foreground=fg)
        style.configure('Horizontal.TProgressbar', background='#ff4fa6', troughcolor=field)
        style.map('TCombobox', fieldbackground=[('readonly', field)], foreground=[('readonly', fg)])
        self.root.option_add('*TCombobox*Listbox.background', field)
        self.root.option_add('*TCombobox*Listbox.foreground', fg)

        frame = ttk.Frame(self.root, padding=8)
        frame.pack(fill='both', expand=True)
        header = ttk.Frame(frame)
        header.pack(fill='x', pady=(0, 6))
        ttk.Label(header, text='BlockFleet', style='Title.TLabel').pack(side='left')
        self.summary = tk.StringVar(value='Starting')
        self.header_buttons = []
        ttk.Label(header, textvariable=self.summary, style='Summary.TLabel').pack(side='left', padx=18)
        for label, style_name, command in (
            ('Emergency stop', 'Stop.TButton', self.emergency_stop),
            ('Disconnect all', 'TButton', lambda: self.send('disconnect-all')),
            ('Run queue', 'Primary.TButton', self.start_workforce),
            ('+ Account', 'TButton', self.add_dialog),
        ):
            button = ttk.Button(header, text=label, style=style_name, command=command, state='disabled')
            button.pack(side='right', padx=(4, 0))
            self.header_buttons.append(button)

        bulkbar = ttk.Frame(frame)
        bulkbar.pack(fill='x', pady=(0, 7))
        self.selection_summary = tk.StringVar(value='Select workers for fleet actions')
        ttk.Label(bulkbar, textvariable=self.selection_summary, style='Muted.TLabel').pack(side='left', padx=(2, 14))
        for label, command, style_name in (
            ('All', self.select_all_workers, 'TButton'),
            ('Connect', lambda: self.bulk_action('connect'), 'Primary.TButton'),
            ('Stop', lambda: self.bulk_action('stop'), 'Stop.TButton'),
            ('Disconnect', lambda: self.bulk_action('disconnect'), 'TButton'),
            ('Formation', lambda: self.bulk_action('goto'), 'TButton'),
            ('Roles', self.edit_capabilities, 'TButton'),
            ('CAPTCHA', self.verification_dialog, 'TButton')):
            ttk.Button(bulkbar, text=label, command=command, style=style_name).pack(side='left', padx=2)

        footer = ttk.Frame(frame)
        footer.pack(side='bottom', fill='x', pady=(5, 0))
        self.connection_status = tk.StringVar(value='Controller starting')
        self.action_status = tk.StringVar(value='')
        ttk.Label(footer, textvariable=self.connection_status, style='Muted.TLabel').pack(side='left')
        ttk.Label(footer, textvariable=self.action_status, style='Muted.TLabel').pack(side='right')

        panes = ttk.Panedwindow(frame, orient='horizontal')
        panes.pack(fill='both', expand=True)
        left = ttk.Frame(panes, padding=(8, 8))
        center = ttk.Frame(panes, padding=(10, 8))
        right = ttk.Frame(panes, padding=(8, 8))
        panes.add(left, weight=0)
        panes.add(center, weight=1)
        panes.add(right, weight=0)
        self.panes = panes
        self.root.after(150, self.initial_panes)
        ttk.Label(left, text='Fleet', style='Title.TLabel').pack(anchor='w', pady=(0, 6))
        self.search = tk.StringVar()
        search = ttk.Entry(left, textvariable=self.search, width=19)
        search.pack(fill='x', pady=(0, 5))
        self.root.bind('<Control-f>', lambda _: search.focus_set())
        self.account_filter = tk.StringVar(value='All accounts')
        ttk.Combobox(left, textvariable=self.account_filter, state='readonly',
                     values=('All accounts', 'Online', 'Offline', 'Connecting'), width=16).pack(fill='x', pady=(0, 8))
        table = ttk.Frame(left)
        table.pack(fill='both', expand=True)
        self.tree = ttk.Treeview(table, columns=('name', 'state', 'health'), show='headings', height=13, selectmode='extended')
        for col, width in [('name', 95), ('state', 120), ('health', 45)]:
            self.tree.heading(col, text=col.capitalize())
            self.tree.column(col, width=width, minwidth=70)
        scroll = ttk.Scrollbar(table, orient='vertical', command=self.tree.yview)
        self.tree.configure(yscrollcommand=scroll.set)
        scroll.pack(side='right', fill='y')
        self.tree.pack(fill='both', expand=True)
        self.tree.tag_configure('online', foreground='#79d5a5')
        self.tree.tag_configure('working', foreground='#f1c47b')
        self.tree.tag_configure('offline', foreground=muted)
        self.tree.bind('<<TreeviewSelect>>', self.selection_changed)
        self.search.trace_add('write', self.filter_changed)
        self.account_filter.trace_add('write', self.filter_changed)
        self.account_detail = tk.StringVar(value='Select an account')
        ttk.Label(left, textvariable=self.account_detail, wraplength=225, justify='left').pack(anchor='w', pady=8)
        controls = ttk.Frame(left)
        controls.pack(fill='x')
        for i, (label, action) in enumerate([('Connect','connect'),('Disconnect','disconnect'),('Approve','approve'),('Login','login')]):
            self.button(controls, label, action, cell=(i//2, i%2))
        controls.columnconfigure(0, weight=1)
        controls.columnconfigure(1, weight=1)
        ttk.Button(left, text='Worker capabilities', command=self.edit_capabilities).pack(fill='x', pady=(5, 0))
        self.reconnect = tk.BooleanVar(value=True)
        self.watch_chat = tk.BooleanVar(value=True)
        ttk.Checkbutton(left, text='Reconnect', variable=self.reconnect).pack(anchor='w', pady=(7, 0))
        ttk.Checkbutton(left, text='Show chat', variable=self.watch_chat, command=self.toggle_watch).pack(anchor='w')

        self.status = tk.StringVar(value='Select an account')
        ttk.Label(center, textvariable=self.status, wraplength=540, style='Muted.TLabel').pack(fill='x', pady=(0, 8))
        workspace = ttk.Panedwindow(center, orient='vertical')
        workspace.pack(fill='both', expand=True)
        tools = ttk.Frame(workspace)
        activity = ttk.Frame(workspace)
        workspace.add(tools, weight=3)
        workspace.add(activity, weight=1)
        tabs = ttk.Notebook(tools)
        self.tabs = tabs
        tabs.pack(fill='both', expand=True)
        missions, warehouse, workforce, travel, jobs, ai, combat, accounts, network = [ttk.Frame(tabs, padding=6) for _ in range(9)]
        for page, title in [(missions,'Mission'),(warehouse,'Stock'),(workforce,'Queue'),(travel,'Travel'),(jobs,'Jobs'),(ai,'AI'),(combat,'Arena'),(accounts,'Acct'),(network,'Net')]:
            tabs.add(page, text=title)
        self.build_missions(missions)
        self.build_warehouse(warehouse)
        self.build_workforce(workforce)
        self.button_grid(jobs, [('New job / queue','jobs-start'),('Stop job','jobs-stop'),('Progress','jobs-status'),
                                ('Area job','area-job'),('Import blueprint','blueprint-job'),('Saved job','jobs-saved'),('Archive checkpoint','jobs-archive')])
        move = ttk.LabelFrame(travel, text='Movement', padding=8)
        move.pack(fill='x')
        coord_row = ttk.Frame(move)
        coord_row.pack(fill='x', pady=(0, 7))
        self.coords = {}
        for i, axis in enumerate(('x','y','z')):
            ttk.Label(coord_row, text=axis.upper()).grid(row=0,column=2*i,padx=(4,3))
            entry = ttk.Entry(coord_row, width=8)
            entry.grid(row=0,column=2*i+1,sticky='ew')
            coord_row.columnconfigure(2*i+1,weight=1)
            self.coords[axis] = entry
        self.button_grid(move, [('Go','goto'),('Route','route'),('Stop','stop'),('Position','position'),('Inventory','inventory')])
        flight = ttk.LabelFrame(travel, text='Elytra', padding=8)
        flight.pack(fill='x', pady=8)
        self.button_grid(flight, [('Fly to waypoint','flight-start'),('Stop flight','flight-stop'),('Land','flight-land')])
        self.rockets = tk.BooleanVar(value=True)
        ttk.Checkbutton(flight, text='Use rockets', variable=self.rockets).pack(anchor='w', pady=5)
        self.button_grid(combat, [('Start arena','arena-start'),('Stop arena','arena-stop'),('Statistics','arena-stats')])
        self.button_grid(accounts, [('Server password','password'),('Reset sign-in','reset'),('Remove account','remove')])
        self.button_grid(ai, [('Enable chat','ai-start')])
        actions = ttk.Frame(ai)
        actions.pack(fill='x', pady=5)
        for i, (label, action) in enumerate([('Disable chat',lambda: self.send('ai-stop')),('Generate reply',self.draft_dialog),
                ('Memory',lambda: self.send('ai-memory')),('Teach',self.teach_dialog),('Clear memory',self.clear_memory),
                ('Check Ollama',lambda: self.send('ollama-status'))]):
            ttk.Button(actions,text=label,command=action).grid(row=i//2,column=i%2,sticky='ew',padx=3,pady=3)
        for i in range(2): actions.columnconfigure(i,weight=1)
        self.build_network(network)
        chat = ttk.Frame(activity)
        chat.pack(fill='x', pady=(5, 5))
        ttk.Label(chat, text='Chat').pack(side='left', padx=(0,6))
        self.message = ttk.Entry(chat)
        self.message.pack(side='left',fill='x',expand=True)
        self.message.bind('<Return>',lambda _: self.perform('chat'))
        self.button(chat,'Send','chat')
        log = ttk.LabelFrame(activity,text='Activity',padding=4)
        log.pack(fill='both',expand=True)
        log_tools = ttk.Frame(log)
        log_tools.pack(fill='x')
        self.auto_scroll = tk.BooleanVar(value=True)
        ttk.Checkbutton(log_tools, text='Auto-scroll', variable=self.auto_scroll).pack(side='left')
        ttk.Button(log_tools, text='Clear', command=self.clear_log).pack(side='right')
        self.output = tk.Text(log,wrap='word',height=5,state='disabled',background=field,foreground=fg,
                              insertbackground=fg,relief='flat',highlightthickness=0)
        scrollbar = ttk.Scrollbar(log,command=self.output.yview)
        scrollbar.pack(side='right',fill='y')
        self.output.configure(yscrollcommand=scrollbar.set)
        self.output.pack(fill='both',expand=True)

        ttk.Label(right,text='Worker details',style='Title.TLabel').pack(anchor='w',pady=(0,8))
        self.metrics = tk.StringVar(value='No online worker selected')
        ttk.Label(right,textvariable=self.metrics,wraplength=275,justify='left').pack(anchor='w',pady=(0,8))
        self.job_progress = ttk.Progressbar(right,mode='determinate',maximum=1)
        self.job_progress.pack(fill='x',pady=(0,8))
        ttk.Label(right,text='Health',style='Muted.TLabel').pack(anchor='w')
        self.health_bar = ttk.Progressbar(right,mode='determinate',maximum=20)
        self.health_bar.pack(fill='x',pady=(0,5))
        ttk.Label(right,text='Hunger',style='Muted.TLabel').pack(anchor='w')
        self.food_bar = ttk.Progressbar(right,mode='determinate',maximum=20)
        self.food_bar.pack(fill='x',pady=(0,8))
        self.map = tk.Canvas(right,width=208,height=208,background=field,highlightthickness=0)
        self.map.pack(anchor='center')
        ttk.Label(right,text='Nearby loaded blocks',style='Muted.TLabel').pack(anchor='center',pady=(3,8))
        self.items = ttk.Treeview(right,columns=('item','count'),show='headings',height=8)
        self.items.heading('item',text='Inventory')
        self.items.heading('count',text='Count')
        self.items.column('item',width=145,minwidth=90)
        self.items.column('count',width=50,anchor='e',minwidth=45)
        inventory = ttk.Frame(right)
        inventory.pack(fill='both', expand=True)
        inventory_scroll = ttk.Scrollbar(inventory, orient='vertical', command=self.items.yview)
        self.items.configure(yscrollcommand=inventory_scroll.set)
        inventory_scroll.pack(side='right', fill='y')
        self.items.pack(in_=inventory, fill='both',expand=True)
        self.last_map = None
        self.update_buttons()

    def build_network(self, parent):
        box = ttk.LabelFrame(parent, text='Connection', padding=8)
        box.pack(fill='x')
        self.network_detail = tk.StringVar(value='No account selected')
        ttk.Button(box, text='Configure transport', command=self.edit_network).pack(anchor='w')
        ttk.Button(box, text='Test transport', command=lambda: self.send('transport-diagnose', name=self.selected()) if self.selected() else None).pack(anchor='w', pady=4)
        ttk.Label(box, textvariable=self.network_detail, wraplength=420, justify='left').pack(anchor='w', pady=(5, 0))
        ttk.Button(box, text='Copy connection status', command=self.copy_connection).pack(anchor='w', pady=(8, 0))

    def edit_network(self):
        name = self.selected()
        if not name:
            return
        if self.rows[name]['state'] != 'offline':
            messagebox.showerror('BlockFleet', 'Disconnect the worker before changing transport.')
            return
        existing = self.rows[name].get('network', {})
        dialog = tk.Toplevel(self.root)
        dialog.title('Transport for ' + name)
        dialog.transient(self.root)
        frame = ttk.Frame(dialog, padding=12)
        frame.pack(fill='both', expand=True)
        mode = tk.StringVar(value=existing.get('mode', 'direct'))
        host = tk.StringVar(value=existing.get('host', ''))
        port = tk.StringVar(value=str(existing.get('port', 1080)))
        timeout = tk.StringVar(value=str(existing.get('timeout', 60000 if existing.get('mode') == 'tor' else 15000)))
        mode.trace_add('write', lambda *_: timeout.set('60000') if mode.get() == 'tor' and timeout.get() == '15000' else None)
        permitted = tk.BooleanVar(value=existing.get('permitted', False))
        for i, (label, widget) in enumerate((('Mode', ttk.Combobox(frame, textvariable=mode,
                    values=('direct','socks5','tor'), state='readonly')),
                ('Proxy host', ttk.Entry(frame, textvariable=host)),
                ('Proxy port', ttk.Entry(frame, textvariable=port)),
                ('Timeout (ms)', ttk.Entry(frame, textvariable=timeout)))):
            ttk.Label(frame, text=label).grid(row=i,column=0,sticky='w',pady=3)
            widget.grid(row=i,column=1,sticky='ew',pady=3)
        ttk.Checkbutton(frame, text='Destination server permits Tor', variable=permitted).grid(row=4,columnspan=2,sticky='w')
        frame.columnconfigure(1,weight=1)
        def save():
            try:
                network = {'mode':mode.get(), 'timeout':int(timeout.get())}
                if mode.get() == 'socks5':
                    network.update(host=host.get().strip(), port=int(port.get()))
                if mode.get() == 'tor':
                    network['permitted'] = permitted.get()
                self.send('network-set', name=name, network=network)
                dialog.destroy()
            except ValueError:
                messagebox.showerror('BlockFleet', 'Enter numeric port and timeout.')
        ttk.Button(frame,text='Save',command=save).grid(row=5,column=1,sticky='e',pady=5)

    def copy_connection(self):
        self.root.clipboard_clear()
        self.root.clipboard_append(self.network_detail.get())
        self.action_status.set('Connection status copied')

    def clear_log(self):
        self.output.configure(state='normal')
        self.output.delete('1.0', 'end')
        self.output.configure(state='disabled')

    def initial_panes(self):
        width = self.panes.winfo_width()
        if width >= 1000:
            self.panes.sashpos(0, 285)
            self.panes.sashpos(1, width - 275)

    def button_grid(self, parent, actions):
        row = ttk.Frame(parent)
        row.pack(fill='x', pady=3)
        for i, (label, action) in enumerate(actions):
            self.button(row, label, action, cell=(i//2,i%2))
        for i in range(min(2,len(actions))):
            row.columnconfigure(i,weight=1)

    def emergency_stop(self):
        self.send('stop-tasks')
        self.log('Stop requested for all tasks.')

    def filter_changed(self, *_):
        self.refresh(list(self.rows.values()))

    def build_warehouse(self, parent):
        canvas = tk.Canvas(parent, highlightthickness=0, height=300, background='#16151d')
        scroll = ttk.Scrollbar(parent, orient='vertical', command=canvas.yview)
        canvas.configure(yscrollcommand=scroll.set)
        scroll.pack(side='right', fill='y')
        canvas.pack(side='left', fill='both', expand=True)
        content = ttk.Frame(canvas)
        window = canvas.create_window((0, 0), window=content, anchor='nw')
        content.bind('<Configure>', lambda _: canvas.configure(scrollregion=canvas.bbox('all')))
        canvas.bind('<Configure>', lambda event: canvas.itemconfigure(window, width=event.width))
        parent = content
        ttk.Label(parent, text='Index operator-owned chests or barrels and request ordinary items.',
                  style='Muted.TLabel').pack(anchor='w')
        location = ttk.LabelFrame(parent, text='Storage location', padding=8)
        location.pack(fill='x', pady=4)
        self.storage_label = tk.StringVar()
        self.storage_point = tk.StringVar()
        for row, (title, variable) in enumerate((('Name', self.storage_label), ('X Y Z', self.storage_point))):
            ttk.Label(location, text=title).grid(row=row, column=0, sticky='w')
            ttk.Entry(location, textvariable=variable).grid(row=row, column=1, sticky='ew', pady=2)
        location.columnconfigure(1, weight=1)
        ttk.Button(location, text='Add location for selected worker server', command=self.add_storage).grid(row=2, column=1, sticky='e')
        request = ttk.LabelFrame(parent, text='Material delivery', padding=8)
        request.pack(fill='x', pady=4)
        self.storage_source = tk.StringVar()
        self.storage_destination = tk.StringVar()
        self.storage_item = tk.StringVar()
        self.storage_count = tk.StringVar(value='1')
        for row, (title, variable) in enumerate((('Source', self.storage_source), ('Destination', self.storage_destination),
                                                  ('Item ID', self.storage_item), ('Count (1–64)', self.storage_count))):
            ttk.Label(request, text=title).grid(row=row, column=0, sticky='w')
            if row < 2:
                widget = ttk.Combobox(request, textvariable=variable, state='readonly')
                if row == 0: self.storage_source_combo = widget
                else: self.storage_destination_combo = widget
            else:
                widget = ttk.Entry(request, textvariable=variable)
            widget.grid(row=row, column=1, sticky='ew', pady=2)
        request.columnconfigure(1, weight=1)
        ttk.Button(request, text='Request delivery', command=self.request_materials).grid(row=4, column=1, sticky='e')
        bar = ttk.Frame(parent)
        bar.pack(fill='x', pady=4)
        for title, action in (('Start deliveries','warehouse-start'),('Pause deliveries','warehouse-stop')):
            ttk.Button(bar, text=title, command=lambda action=action: self.send(action)).pack(side='left', padx=2)
        ttk.Button(bar, text='Review / skip', command=self.review_warehouse).pack(side='left', padx=2)
        self.warehouse_tree = ttk.Treeview(parent, columns=('item','route','count','state'), show='headings', height=5)
        for col in ('item','route','count','state'):
            self.warehouse_tree.heading(col, text=col.capitalize())
        self.warehouse_tree.pack(fill='both', expand=True)
        self.warehouse_detail = tk.StringVar(value='No material requests')
        ttk.Label(parent, textvariable=self.warehouse_detail, wraplength=500).pack(anchor='w')
        self.warehouse_tree.bind('<<TreeviewSelect>>', lambda _: self.show_warehouse_detail())

    def add_storage(self):
        name = self.selected()
        try:
            point = [int(value) for value in self.storage_point.get().split()]
        except ValueError:
            messagebox.showerror('BlockFleet', 'Enter integer X Y Z coordinates.')
            return
        if name:
            self.send('warehouse-location', worker=name, label=self.storage_label.get(), point=point)

    def request_materials(self):
        try:
            count = int(self.storage_count.get())
        except ValueError:
            messagebox.showerror('BlockFleet', 'Enter an integer item count.')
            return
        self.send('warehouse-request', permission=True, source=self.storage_source.get(),
                  destination=self.storage_destination.get(), item=self.storage_item.get(), count=count)

    def review_warehouse(self):
        selection = self.warehouse_tree.selection()
        if selection and messagebox.askyesno('BlockFleet', 'Skip after inspecting both containers and worker inventory?'):
            self.send('warehouse-review', requestId=selection[0])

    def render_warehouse(self, data):
        self.storage_locations = data['locations']
        locations = [row['label'] for row in data['locations']]
        self.storage_source_combo.configure(values=locations)
        self.storage_destination_combo.configure(values=locations)
        self.warehouse_rows = {row['id']: row for row in data['requests']}
        for key in self.warehouse_tree.get_children():
            if key not in self.warehouse_rows:
                self.warehouse_tree.delete(key)
        for key, row in self.warehouse_rows.items():
            values = (row['item'], row['source'] + ' → ' + row['destination'], row['count'], row['state'])
            if self.warehouse_tree.exists(key): self.warehouse_tree.item(key, values=values)
            else: self.warehouse_tree.insert('', 'end', iid=key, values=values)
        self.show_warehouse_detail()

    def show_warehouse_detail(self):
        selection = self.warehouse_tree.selection()
        row = self.warehouse_rows.get(selection[0]) if selection else None
        self.warehouse_detail.set((row.get('error') or row.get('worker') or row['state']) if row else 'No material requests')

    def select_all_workers(self):
        self.tree.selection_set(self.tree.get_children())
        self.selection_summary.set(f'{len(self.tree.selection())} workers selected')

    def bulk_action(self, action):
        names = list(self.tree.selection())
        if not names or not self.controller_ready:
            return
        if action == 'goto':
            if not messagebox.askyesno('BlockFleet', 'Confirm group travel is permitted at the selected coordinates.'):
                return
            data = {axis: entry.get().strip() for axis, entry in self.coords.items()}
            self.send('bulk-goto', names=names, permission=True, spacing=3, **data)
        else:
            self.send('bulk-' + action, names=names, reconnect=self.reconnect.get())

    def verification_dialog(self):
        name = self.selected()
        if name:
            self.send('verification-status', name=name)

    def show_verification(self, data):
        dialog = tk.Toplevel(self.root)
        dialog.title('Manual verification')
        dialog.transient(self.root)
        frame = ttk.Frame(dialog, padding=14)
        frame.pack(fill='both', expand=True)
        ttk.Label(frame, text='Account state: ' + data['state']).pack(anchor='w')
        if data.get('reason'):
            ttk.Label(frame, text='Last connection result: ' + data['reason'], wraplength=410, justify='left').pack(anchor='w', pady=4)
        if data.get('code'):
            ttk.Label(frame, text='Microsoft device code: ' + data['code']).pack(anchor='w', pady=8)
            ttk.Button(frame, text='Copy code', command=lambda: self.root.clipboard_clear() or self.root.clipboard_append(data['code'])).pack(anchor='w')
            ttk.Button(frame, text='Open Microsoft verification', command=lambda: webbrowser.open(data['url'])).pack(anchor='w', pady=4)
        else:
            ttk.Label(frame, text=('Connect the Microsoft account to receive a device code.' if data.get('auth') == 'microsoft'
                                   else 'This profile uses server login. Follow the server’s own verification instructions.'),
                      wraplength=410, justify='left').pack(anchor='w', pady=8)
        ttk.Label(frame, text='Complete any server CAPTCHA in the server’s own verification flow. BlockFleet cannot solve or bypass it.',
                  wraplength=410, justify='left').pack(anchor='w', pady=8)
        ttk.Button(frame, text='Close', command=dialog.destroy).pack(anchor='e')

    def edit_capabilities(self):
        names = list(self.tree.selection())
        if not names:
            return
        dialog = tk.Toplevel(self.root)
        dialog.title('Worker capabilities')
        dialog.transient(self.root)
        frame = ttk.Frame(dialog, padding=12)
        frame.pack(fill='both', expand=True)
        ttk.Label(frame, text='Assign selected workers these capabilities:').pack(anchor='w')
        roles = ('builder','logistics','supply','transportation','stasis','maintenance','survey')
        current = set(self.rows.get(names[0], {}).get('capabilities', []))
        choices = {role: tk.BooleanVar(value=role in current) for role in roles}
        for role, value in choices.items():
            ttk.Checkbutton(frame, text=role.capitalize(), variable=value).pack(anchor='w')
        def save():
            capabilities = [role for role, value in choices.items() if value.get()]
            self.send('bulk-roles', names=names, capabilities=capabilities)
            dialog.destroy()
        ttk.Button(frame, text='Save', command=save).pack(anchor='e', pady=8)

    def build_missions(self, parent):
        canvas = tk.Canvas(parent, highlightthickness=0, height=220, background='#16151d')
        scroll = ttk.Scrollbar(parent, orient='vertical', command=canvas.yview)
        canvas.configure(yscrollcommand=scroll.set)
        scroll.pack(side='right', fill='y')
        canvas.pack(side='left', fill='both', expand=True)
        content = ttk.Frame(canvas)
        window = canvas.create_window((0, 0), window=content, anchor='nw')
        content.bind('<Configure>', lambda _: canvas.configure(scrollregion=canvas.bbox('all')))
        canvas.bind('<Configure>', lambda event: canvas.itemconfigure(window, width=event.width))
        parent = content
        ttk.Label(parent, text='Select workers in the fleet list, then add task stages.',
                  style='Muted.TLabel').pack(anchor='w')
        form = ttk.LabelFrame(parent, text='Task stage', padding=8)
        form.pack(fill='x', pady=6)
        self.mission_kind = tk.StringVar(value='inspect')
        self.mission_point = tk.StringVar()
        self.mission_item = tk.StringVar()
        self.mission_source = tk.StringVar()
        self.mission_destination = tk.StringVar()
        self.mission_count = tk.StringVar(value='1')
        self.mission_requires = tk.StringVar()
        self.mission_dependencies = tk.StringVar()
        self.mission_priority = tk.StringVar(value='0')
        self.mission_timeout = tk.StringVar(value='300000')
        fields = [('Action', ttk.Combobox(form, textvariable=self.mission_kind, state='readonly',
                   values=('walk','inspect','verify','mine','place','harvest','deposit','withdraw','stock','equip','eat','wait','deliver'))),
                  ('X Y Z', ttk.Entry(form, textvariable=self.mission_point)),
                  ('Item ID', ttk.Entry(form, textvariable=self.mission_item)),
                  ('Storage source', ttk.Entry(form, textvariable=self.mission_source)),
                  ('Storage destination', ttk.Entry(form, textvariable=self.mission_destination)),
                  ('Count (1–64)', ttk.Entry(form, textvariable=self.mission_count)),
                  ('Capability', ttk.Combobox(form, textvariable=self.mission_requires, state='readonly',
                   values=('', 'builder','logistics','supply','transportation','stasis','maintenance','survey'))),
                  ('After task IDs', ttk.Entry(form, textvariable=self.mission_dependencies)),
                  ('Priority', ttk.Entry(form, textvariable=self.mission_priority)),
                  ('Timeout (ms)', ttk.Entry(form, textvariable=self.mission_timeout))]
        for i, (label, widget) in enumerate(fields):
            ttk.Label(form, text=label).grid(row=i, column=0, sticky='w', pady=2)
            widget.grid(row=i, column=1, sticky='ew', pady=2)
        form.columnconfigure(1, weight=1)
        ttk.Button(form, text='Add stage', command=self.add_mission_task).grid(row=len(fields), column=1, sticky='e')
        self.mission_task_tree = ttk.Treeview(parent, columns=('id','action','point','after'), show='headings', height=4)
        for col in ('id','action','point','after'):
            self.mission_task_tree.heading(col, text=col.capitalize())
        self.mission_task_tree.pack(fill='x', pady=4)
        bar = ttk.Frame(parent)
        bar.pack(fill='x')
        ttk.Button(bar, text='AI draft', command=self.propose_mission).pack(side='left', padx=2)
        ttk.Button(bar, text='Load template', command=self.load_mission_template).pack(side='left', padx=2)
        ttk.Button(bar, text='Save template', command=self.save_mission_template).pack(side='left', padx=2)
        for label, fn in [('Create mission', self.create_mission), ('Start / resume', lambda: self.mission_action('start')),
                          ('Pause', lambda: self.mission_action('pause')), ('Cancel', lambda: self.mission_action('cancel')),
                          ('Review / skip task', self.review_mission_task)]:
            ttk.Button(bar, text=label, command=fn).pack(side='left', padx=2)
        self.mission_tree = ttk.Treeview(parent, columns=('name','state','progress'), show='headings', height=5)
        for col in ('name','state','progress'):
            self.mission_tree.heading(col, text=col.capitalize())
        self.mission_tree.pack(fill='both', expand=True, pady=5)
        report_bar = ttk.Frame(parent)
        report_bar.pack(fill='x')
        ttk.Button(report_bar, text='Archive finished', command=lambda: self.mission_action('archive')).pack(side='left')
        ttk.Button(report_bar, text='Export selected mission report', command=self.export_mission_report).pack(side='right')
        self.mission_detail = tk.StringVar(value='No mission selected')
        ttk.Label(parent, textvariable=self.mission_detail, wraplength=500).pack(anchor='w')
        self.mission_tree.bind('<<TreeviewSelect>>', lambda _: self.show_mission_detail())

    def propose_mission(self):
        workers = list(self.tree.selection())
        if not workers:
            messagebox.showerror('BlockFleet', 'Select workers first.')
            return
        objective = simpledialog.askstring('Mission draft', 'Describe an authorized objective:', parent=self.root)
        if objective:
            self.send('mission-engine-propose', objective=objective, workers=workers)

    def load_mission_template(self):
        path = filedialog.askopenfilename(filetypes=[('Mission template', '*.json')])
        if not path:
            return
        try:
            if Path(path).stat().st_size > 256000:
                raise ValueError('Template exceeds 256 KB')
            data = json.loads(Path(path).read_text(encoding='utf-8'))
            tasks = data.get('tasks') if isinstance(data, dict) else None
            if not isinstance(tasks, list) or not 1 <= len(tasks) <= 128 or any(not isinstance(task, dict) for task in tasks):
                raise ValueError('Template requires 1–128 task stages')
            self.mission_tasks = tasks
            for key in self.mission_task_tree.get_children():
                self.mission_task_tree.delete(key)
            for i, task in enumerate(tasks):
                steps = task.get('steps') or []
                action = 'deliver' if task.get('delivery') else steps[0].get('kind', '') if steps and isinstance(steps[0], dict) else 'blueprint'
                point = steps[0].get('point', '') if steps and isinstance(steps[0], dict) else ''
                self.mission_task_tree.insert('', 'end', iid=str(i), values=(task.get('id', f'task-{i+1}'), action,
                    str(point), ', '.join(task.get('dependencies', []))))
        except (OSError, ValueError, TypeError, KeyError) as error:
            messagebox.showerror('BlockFleet', str(error))

    def save_mission_template(self):
        if not self.mission_tasks:
            messagebox.showerror('BlockFleet', 'Add task stages before saving a template.')
            return
        path = filedialog.asksaveasfilename(defaultextension='.json', filetypes=[('Mission template', '*.json')])
        if path:
            try:
                Path(path).write_text(json.dumps({'tasks': self.mission_tasks}, indent=2) + '\n', encoding='utf-8')
            except OSError as error:
                messagebox.showerror('BlockFleet', str(error))

    def add_mission_task(self):
        kind = self.mission_kind.get()
        try:
            priority = int(self.mission_priority.get())
            timeout = int(self.mission_timeout.get())
        except ValueError:
            messagebox.showerror('BlockFleet', 'Priority and timeout must be integers.')
            return
        task = {'id': f'task-{len(self.mission_tasks)+1}',
                'priority': priority, 'timeoutMs': timeout,
                'dependencies': [part.strip() for part in self.mission_dependencies.get().split(',') if part.strip()],
                'requires': [self.mission_requires.get()] if self.mission_requires.get() else []}
        point = self.mission_point.get().strip()
        item = self.mission_item.get().strip()
        if kind == 'deliver':
            try:
                count = int(self.mission_count.get())
            except ValueError:
                messagebox.showerror('BlockFleet', 'Delivery count must be an integer.')
                return
            if not 1 <= count <= 64 or not self.mission_source.get().strip() or not self.mission_destination.get().strip() or not item:
                messagebox.showerror('BlockFleet', 'Enter source, destination, item and count (1–64).')
                return
            task['delivery'] = {'source':self.mission_source.get().strip(),
                                'destination':self.mission_destination.get().strip(), 'item':item, 'count':count}
            point = task['delivery']['source'] + ' → ' + task['delivery']['destination']
        else:
            task['steps'] = [{'kind': kind}]
            if point:
                task['steps'][0]['point'] = point
            if item:
                task['steps'][0]['item'] = item
        self.mission_tasks.append(task)
        self.mission_task_tree.insert('', 'end', iid=task['id'], values=(task['id'], kind, point, ', '.join(task['dependencies'])))

    def create_mission(self):
        workers = list(self.tree.selection())
        if not workers or not self.mission_tasks:
            messagebox.showerror('BlockFleet', 'Select workers and add at least one task stage.')
            return
        self.send('mission-engine-create', permission=True, label='Fleet mission', workers=workers, tasks=self.mission_tasks)

    def mission_action(self, action):
        selection = self.mission_tree.selection()
        if selection:
            self.send('mission-engine-' + action, missionId=selection[0])

    def review_mission_task(self):
        selection = self.mission_tree.selection()
        if not selection:
            return
        mission = self.mission_rows[selection[0]]
        task = next((task for task in mission['tasks'] if task['state'] == 'attention'), None)
        if task and messagebox.askyesno('BlockFleet', f'Skip {task["id"]} after inspecting its saved job and inventory?'):
            self.send('mission-engine-review', missionId=selection[0], taskId=task['id'])

    def render_missions(self, missions):
        self.mission_rows = {mission['id']: mission for mission in missions}
        for key in self.mission_tree.get_children():
            if key not in self.mission_rows:
                self.mission_tree.delete(key)
        for key, mission in self.mission_rows.items():
            done = sum(task['state'] == 'completed' for task in mission['tasks'])
            values = (mission['label'], mission['state'], f'{done}/{len(mission["tasks"])}')
            if self.mission_tree.exists(key):
                self.mission_tree.item(key, values=values)
            else:
                self.mission_tree.insert('', 'end', iid=key, values=values)
        self.show_mission_detail()

    def show_mission_detail(self):
        selection = self.mission_tree.selection()
        mission = self.mission_rows.get(selection[0]) if selection else None
        self.mission_detail.set(' | '.join(f'{task["id"]}: {task["state"]} {task["worker"] or ""} {task["error"]}'
                           for task in mission['tasks']) if mission else 'No mission selected')

    def export_mission_report(self):
        selection = self.mission_tree.selection()
        mission = self.mission_rows.get(selection[0]) if selection else None
        if not mission:
            messagebox.showinfo('Mission report', 'Select a mission first.')
            return
        path = filedialog.asksaveasfilename(defaultextension='.txt', filetypes=[('Text report', '*.txt')])
        if not path:
            return
        def date(value):
            return time.strftime('%Y-%m-%d %H:%M:%S', time.localtime(value / 1000)) if value else '—'
        completed = sum(task['state'] == 'completed' for task in mission['tasks'])
        lines = ['BlockFleet mission report', f"Mission: {mission['label']} ({mission['id']})",
                 f"State: {mission['state']}", f"Created: {date(mission.get('created'))}",
                 f"Started: {date(mission.get('started'))}", f"Finished: {date(mission.get('finished'))}",
                 f"Workers: {', '.join(mission['workers'])}", f"Stages: {completed}/{len(mission['tasks'])} completed", '']
        for task in mission['tasks']:
            detail = task.get('delivery')
            material = f" | {detail['item']} {detail['count']} from {detail['source']} to {detail['destination']}" if detail else ''
            lines.append(f"{task['id']}: {task['state']} | {task.get('worker') or 'unassigned'}{material}")
            if task.get('error'):
                lines.append('  ' + task['error'])
        try:
            Path(path).write_text('\n'.join(lines) + '\n', encoding='utf-8')
        except OSError as error:
            messagebox.showerror('Mission report', str(error))

    def build_workforce(self, parent):
        bar = ttk.Frame(parent)
        bar.pack(fill='x')
        for i, (label, action) in enumerate((
            ('Kit transfer', lambda: self.kit_dialog(False)),
            ('Stock check', lambda: self.kit_dialog(True)),
            ('Import job', self.queue_job_file),
            ('Construction', lambda: self.blueprint_dialog(self.selected()) if self.selected() else messagebox.showinfo('Construction','Select a worker first.')),
            ('Start', self.start_workforce),
            ('Stop', lambda: self.send('workforce-stop')),
            ('Review / skip', lambda: self.edit_workforce('skip')),
            ('Remove', lambda: self.edit_workforce('remove')),
            ('Clear finished', lambda: self.send('workforce-edit', edit='clear')),
        )):
            ttk.Button(bar, text=label, command=action).grid(row=i//2, column=i%2, sticky='ew', padx=2, pady=2)
        for i in range(2):
            bar.columnconfigure(i,weight=1)
        self.workforce_status = tk.StringVar(value='No queued jobs')
        ttk.Label(parent, textvariable=self.workforce_status, wraplength=440).pack(anchor='w', pady=(5, 3))
        cols = ('worker', 'job', 'state', 'progress')
        self.workforce_tree = ttk.Treeview(parent, columns=cols, show='headings', height=5, selectmode='browse')
        for col, width in zip(cols, (95, 155, 90, 75)):
            self.workforce_tree.heading(col, text=col.capitalize())
            self.workforce_tree.column(col, width=width, minwidth=70)
        self.workforce_tree.pack(fill='both', expand=True)
        self.workforce_tree.bind('<<TreeviewSelect>>', lambda _: self.show_workforce_detail())
        self.workforce_detail = tk.StringVar(value='')
        ttk.Label(parent, textvariable=self.workforce_detail, wraplength=440).pack(anchor='w', pady=(3, 0))

    def kit_dialog(self, stock_only):
        name = self.selected()
        if not name:
            messagebox.showinfo('Workforce', 'Select a worker first.')
            return
        fields = [('Job name', 'label', 'Stock check' if stock_only else 'Kit transfer'),
                  ('Source container X Y Z', 'source', ''),
                  ('Items (item count, item count)', 'items', 'cobblestone 64, bread 16')]
        if not stock_only:
            fields += [('Destination container X Y Z', 'destination', ''), ('Number of kits', 'quantity', '1')]
        def submit(data):
            if not data.pop('permission'):
                raise ValueError('Confirm permission first.')
            label = data.pop('label')
            return self.send('workforce-add', name=name, label=label, permission=True,
                             kit={**data, 'stockOnly': stock_only}) is not None
        self.form_dialog(f'{"Stock check" if stock_only else "Kit transfer"} - {name}', fields, submit,
                         [('Authorized containers', 'permission', False)])

    def queue_job_file(self):
        name = self.selected()
        if not name:
            messagebox.showinfo('Workforce', 'Select a worker first.')
            return
        filename = filedialog.askopenfilename(filetypes=[('JSON job', '*.json')])
        if not filename:
            return
        try:
            path = Path(filename)
            if path.stat().st_size > 2_000_000:
                raise ValueError('Job file is too large.')
            raw = json.loads(path.read_text(encoding='utf-8'))
            data = {'steps': raw} if isinstance(raw, list) else raw
            if not isinstance(data, dict):
                raise ValueError('Expected job object or step list.')
            modes = [key for key in ('steps', 'area', 'blueprint') if key in data]
            if len(modes) != 1:
                raise ValueError('Expected one of steps, area or blueprint.')
            if messagebox.askyesno('Workforce', f'Queue {path.name} for {name}? Confirm you control the job area.'):
                self.send('workforce-add', name=name, label=path.stem, permission=True, **{modes[0]: data[modes[0]]})
        except (ValueError, OSError) as error:
            messagebox.showerror('Workforce', str(error))

    def start_workforce(self):
        if not any(row.get('state') == 'queued' for row in self.workforce_rows.values()):
            self.action_status.set('No queued jobs')
            return
        if messagebox.askyesno('Run queue', 'Run the queued jobs in your authorized areas?'):
            self.send('workforce-start', permission=True)

    def edit_workforce(self, action):
        selection = self.workforce_tree.selection()
        if not selection:
            return
        if action == 'skip' and not messagebox.askyesno('Review interrupted job', 'Inspect the worker inventory and affected containers first. Skip the remaining steps of this job and archive its checkpoint?'):
            return
        self.send('workforce-edit', edit=action, jobId=selection[0])

    def show_workforce_detail(self):
        selection = self.workforce_tree.selection()
        row = self.workforce_rows.get(selection[0], {}) if selection else {}
        self.workforce_detail.set(' | '.join(filter(None, [row.get('error', ''), ', '.join(row.get('stock', []))])))

    def render_workforce(self, data):
        self.workforce_rows = {row['id']: row for row in data['rows']}
        counts = {state: sum(row['state'] == state for row in data['rows'])
                  for state in ('queued', 'running', 'completed', 'review')}
        summary = '  ·  '.join(f'{counts[state]} {state}' for state in counts)
        self.workforce_status.set(summary + '\n' + (data['message'] or ('Ready' if data['rows'] else 'No queued jobs')))
        for key in self.workforce_tree.get_children():
            if key not in self.workforce_rows:
                self.workforce_tree.delete(key)
        for key, row in self.workforce_rows.items():
            values = (row['name'], row['label'], row['state'], f"{row['done']}/{row['total']}")
            if self.workforce_tree.exists(key):
                self.workforce_tree.item(key, values=values)
            else:
                self.workforce_tree.insert('', 'end', iid=key, values=values)
        self.show_workforce_detail()

    def button(self, parent, label, action, cell=None):
        button = ttk.Button(parent, text=label, command=lambda: self.perform(action))
        if cell is None:
            button.pack(side='left', padx=(0, 4))
        else:
            button.grid(row=cell[0], column=cell[1], sticky='ew', padx=2, pady=3)
        self.buttons[action] = button

    def selected(self):
        selection = self.tree.selection()
        return selection[0] if selection else None

    def update_buttons(self):
        self.selection_summary.set(f'{len(self.tree.selection())} workers selected' if self.tree.selection() else 'Select workers for fleet actions')
        row = self.rows.get(self.selected(), {})
        state = row.get('state')
        active = state is not None and state != 'offline'
        allowed = {'connect': state == 'offline', 'approve': state == 'awaiting approval',
                   'disconnect': active, 'reset': state == 'offline' and row.get('auth') == 'microsoft',
                   'remove': state == 'offline',
                   'arena-start': state == 'online' and not row.get('arena') and not row.get('flight'),
                   'flight-start': state == 'online' and not row.get('arena') and not row.get('flight'),
                   'flight-stop': active and row.get('flight'),
                   'flight-land': active and row.get('flight'),
                   'arena-stats': bool(row),
                   'ai-start': state == 'online' and not row.get('aiChat'),
                   'route': state == 'online' and not row.get('arena') and not row.get('flight'),
                   'arena-stop': active and row.get('arena'),
                   'goto': state == 'online' and not row.get('arena') and not row.get('flight'),
                   'password': state == 'offline' and row.get('auth') == 'offline',
                   'login': state in ('waiting for spawn', 'online') and row.get('auth') == 'offline'}
        allowed.update({'jobs-start': state == 'online' and not any(row.get(k) for k in ('jobs', 'flight', 'arena')),
                        'jobs-stop': bool(row.get('jobs')), 'jobs-status': state == 'online'})
        allowed.update({'area-job': state == 'online' and not any(row.get(k) for k in ('jobs','flight','arena')),
                        'blueprint-job': state == 'online' and not any(row.get(k) for k in ('jobs','flight','arena')),
                        'jobs-saved': bool(row) and not row.get('jobs'),
                        'jobs-archive': bool(row) and not row.get('jobs')})
        if row.get('jobs'):
            for action in ('goto', 'route', 'flight-start', 'arena-start'):
                allowed[action] = False
        for action, button in self.buttons.items():
            button.configure(state='normal' if self.controller_ready and allowed.get(action, state == 'online') else 'disabled')
        if row:
            self.status.set(f"{row['name']}: {state}" + (f" | {row['error']}" if row.get('error') else ''))
            self.network_detail.set(f"{row['name']} @ {row['host']}:{row['port']}\n{row['auth']} · {state} · {row.get('network', {}).get('mode', 'direct')}" + (f"\n{row['error']}" if row.get('error') else ''))
            task = row.get('task') or 'Idle'
            self.account_detail.set(f"{row['host']}:{row['port']} · {row['auth']}\n{task}" + (' · AI chat' if row.get('aiChat') else ''))
        else:
            self.account_detail.set('Select an account')
            self.status.set('No account selected')
            self.network_detail.set('No account selected')

    def add_dialog(self):
        dialog = tk.Toplevel(self.root)
        dialog.title('Add account')
        dialog.transient(self.root)
        dialog.grab_set()
        form = ttk.Frame(dialog, padding=12)
        form.pack(fill='both', expand=True)
        values = {key: tk.StringVar(value=value) for key, value in
                  [('name', ''), ('host', 'play.6b6t.org'), ('port', '25565'), ('version', 'auto'), ('auth', 'microsoft')]}
        fields = {}
        for i, (key, variable) in enumerate(values.items()):
            ttk.Label(form, text=key.capitalize()).grid(row=i, column=0, sticky='w', padx=(0, 10), pady=4)
            if key == 'auth':
                field = ttk.Combobox(form, textvariable=variable, values=('microsoft', 'offline'), state='readonly')
            else:
                field = ttk.Entry(form, textvariable=variable, width=30)
            fields[key] = field
            field.grid(row=i, column=1, sticky='ew', pady=4)
            if key == 'name':
                field.focus_set()

        password = tk.StringVar()
        auto_login = tk.BooleanVar(value=True)
        remember = tk.BooleanVar(value=False)
        ttk.Label(form, text='Server password').grid(row=5, column=0, sticky='w', pady=4)
        password_entry = ttk.Entry(form, textvariable=password, show='*', width=30)
        password_entry.grid(row=5, column=1, sticky='ew', pady=4)
        auto_check = ttk.Checkbutton(form, text='Auto-login', variable=auto_login)
        auto_check.grid(row=6, column=1, sticky='w')
        remember_check = ttk.Checkbutton(form, text='Remember in keyring', variable=remember)
        remember_check.grid(row=7, column=1, sticky='w')

        def auth_changed(*_):
            mode = 'normal' if values['auth'].get() == 'offline' else 'disabled'
            for field in (password_entry, auto_check, remember_check):
                field.configure(state=mode)
            if mode == 'disabled':
                password.set('')
                remember.set(False)

        values['auth'].trace_add('write', auth_changed)
        auth_changed()

        def save():
            if str(save_button['state']) == 'disabled':
                return
            data = {key: value.get().strip() for key, value in values.items()}
            if not data['name'] or not data['host'] or not data['port']:
                messagebox.showerror('Account', 'Name, host and port are required.', parent=dialog)
                return
            if data['auth'] == 'offline':
                data.update(password=password.get(), autoLogin=auto_login.get(), remember=remember.get())
            request = self.send('add', **data)
            if request is not None:
                self.add_requests[request] = dialog
                save_button.configure(state='disabled')

        save_button = ttk.Button(form, text='Save', command=save)
        save_button.grid(row=8, column=1, sticky='e', pady=(8, 0))
        dialog.save_button = save_button
        dialog.bind('<Return>', lambda _: save())

    def password_dialog(self, name, login=False):
        dialog = tk.Toplevel(self.root)
        dialog.title('Server login' if login else 'Server password')
        dialog.transient(self.root)
        dialog.grab_set()
        form = ttk.Frame(dialog, padding=12)
        form.pack(fill='both', expand=True)
        row = self.rows[name]
        ttk.Label(form, text=f"{name} @ {row['host']}:{row['port']}").pack(anchor='w')
        ttk.Label(form, text='Server password (blank uses saved password)').pack(anchor='w', pady=(8, 2))
        password = tk.StringVar()
        entry = ttk.Entry(form, textvariable=password, show='*', width=35)
        entry.pack(fill='x')
        entry.focus_set()
        auto_login = tk.BooleanVar(value=row.get('autoLogin', False))
        remember = tk.BooleanVar(value=row.get('rememberPassword', False))
        if not login:
            ttk.Checkbutton(form, text='Auto-login', variable=auto_login).pack(anchor='w')
            ttk.Checkbutton(form, text='Remember in keyring', variable=remember).pack(anchor='w')
        bar = ttk.Frame(form)
        bar.pack(fill='x', pady=(8, 0))

        def submit(action):
            if str(save_button['state']) == 'disabled':
                return
            data = {'name': name}
            if action != 'forget-password':
                data['password'] = password.get()
            if action == 'password':
                data.update(autoLogin=auto_login.get(), remember=remember.get())
            request = self.send(action, **data)
            if request is not None:
                self.add_requests[request] = dialog
                save_button.configure(state='disabled')

        save_button = ttk.Button(bar, text='Login' if login else 'Save',
                                 command=lambda: submit('login' if login else 'password'))
        save_button.pack(side='right')
        dialog.save_button = save_button
        if not login:
            ttk.Button(bar, text='Forget password', command=lambda: submit('forget-password')).pack(side='left')
        dialog.bind('<Return>', lambda _: submit('login' if login else 'password'))

    def monitor(self, event, **fields):
        if self.monitor_file:
            if self.monitor_file.tell() >= 5_000_000:
                self.monitor_file.close()
                os.replace(self.monitor_path, self.monitor_path + '.1')
                self.monitor_file = os.fdopen(os.open(self.monitor_path, os.O_WRONLY | os.O_CREAT | os.O_APPEND, 0o600), 'a', buffering=1)
            self.monitor_file.write(json.dumps({'time': time.time(), 'event': event, **fields}, separators=(',', ':')) + '\n')

    def send(self, action, **data):
        if self.closed or self.process.poll() is not None:
            self.log('Controller is not running.')
            return None
        self.counter += 1
        request = {'id': self.counter, 'action': action, **data}
        try:
            self.process.stdin.write(json.dumps(request) + '\n')
            self.process.stdin.flush()
        except (BrokenPipeError, OSError):
            self.log('Controller disconnected.')
            return None
        if action not in ('list', 'telemetry', 'workforce-list', 'warehouse-list', 'mission-engine-list'):
            self.monitor('request', action=action, worker=str(data.get('name') or data.get('worker') or '')[:16])
        return self.counter

    def perform(self, action):
        name = self.selected()
        if not name or str(self.buttons[action]['state']) == 'disabled':
            return
        if action in ('remove', 'reset', 'jobs-archive') and not messagebox.askyesno('BlockFleet',
                'Archive the saved job after inspecting its inventory and world effects?' if action == 'jobs-archive' else f'{action.capitalize()} {name}?'):
            return
        if action in ('password', 'login'):
            self.password_dialog(name, login=action == 'login')
            return
        if action == 'ai-start':
            self.ai_dialog(name)
            return
        if action == 'jobs-start':
            self.jobs_dialog(name)
            return
        if action == 'area-job':
            self.area_dialog(name)
            return
        if action == 'blueprint-job':
            self.blueprint_dialog(name)
            return
        if action == 'route':
            self.route_dialog(name)
            return
        if action == 'arena-start':
            self.arena_dialog(name)
            return
        data = {'name': name}
        if action == 'jobs-archive':
            data['permission'] = True
        if action == 'connect':
            data['reconnect'] = self.reconnect.get()
            data['watch'] = self.watch_chat.get()
        if action in ('goto', 'flight-start'):
            data.update({axis: entry.get().strip() for axis, entry in self.coords.items()})
        if action == 'flight-start':
            if not messagebox.askyesno('Elytra', 'Confirm permitted flight. Stop does not brake midair.'):
                return
            data.update(permission=True, rockets=self.rockets.get())
        elif action == 'chat':
            data['message'] = self.message.get()
        request_id = self.send(action, **data)
        if action == 'jobs-saved' and request_id is not None:
            self.job_requests[request_id] = name
        if action == 'chat' and request_id is not None:
            self.chat_requests[request_id] = (name, data['message'])

    def form_dialog(self, title, fields, submit, checks=()):
        dialog = tk.Toplevel(self.root)
        dialog.title(title)
        dialog.transient(self.root)
        dialog.grab_set()
        frame = ttk.Frame(dialog, padding=12)
        frame.pack(fill='both', expand=True)
        values = {}
        for label, key, initial in fields:
            ttk.Label(frame, text=label).pack(anchor='w')
            value = tk.StringVar(value=initial)
            ttk.Entry(frame, textvariable=value, width=48).pack(fill='x', pady=(0, 6))
            values[key] = value
        for label, key, initial in checks:
            value = tk.BooleanVar(value=initial)
            ttk.Checkbutton(frame, text=label, variable=value).pack(anchor='w')
            values[key] = value

        def apply():
            data = {key: value.get() for key, value in values.items()}
            try:
                if submit(data):
                    dialog.destroy()
            except (ValueError, OSError) as error:
                messagebox.showerror(title, str(error), parent=dialog)

        ttk.Button(frame, text='OK', command=apply).pack(anchor='e', pady=(8, 0))

    def jobs_dialog(self, name):
        window = tk.Toplevel(self.root)
        window.title(f'Jobs - {name}')
        window.transient(self.root)
        window.geometry('660x490')
        frame = ttk.Frame(window, padding=12)
        frame.pack(fill='both', expand=True)
        steps = []
        kinds = ('walk', 'inspect', 'mine', 'place', 'harvest', 'deposit', 'withdraw', 'craft', 'equip', 'eat', 'wait', 'look', 'fish', 'activate')
        fields = {'kind': tk.StringVar(value='walk'), 'point': tk.StringVar(value=''),
                  'item': tk.StringVar(value=''), 'count': tk.StringVar(value='1'), 'slot': tk.StringVar(value='hand')}
        editor = ttk.Frame(frame)
        editor.pack(fill='x')
        widgets = {}
        for i, (key, label) in enumerate((('kind', 'Action'), ('point', 'X Y Z'), ('item', 'Item / block ID'), ('count', 'Count / seconds'), ('slot', 'Equipment slot'))):
            ttk.Label(editor, text=label).grid(row=i, column=0, sticky='w', pady=2)
            if key in ('kind', 'slot'):
                widget = ttk.Combobox(editor, textvariable=fields[key], state='readonly', values=kinds if key == 'kind' else ('hand', 'off-hand', 'head', 'torso', 'legs', 'feet'))
            else:
                widget = ttk.Entry(editor, textvariable=fields[key], width=40)
            widget.grid(row=i, column=1, sticky='ew', padx=8, pady=2)
            widgets[key] = widget
        editor.columnconfigure(1, weight=1)
        hint = tk.StringVar()
        ttk.Label(frame, textvariable=hint, wraplength=600).pack(anchor='w', pady=4)
        def changed(*_):
            kind = fields['kind'].get()
            needed = {'point': kind in ('walk', 'inspect', 'mine', 'place', 'harvest', 'deposit', 'withdraw', 'craft', 'look', 'activate'),
                      'item': kind in ('mine', 'place', 'deposit', 'withdraw', 'craft', 'equip', 'eat', 'activate'),
                      'count': kind in ('deposit', 'withdraw', 'craft', 'wait'), 'slot': kind == 'equip'}
            for key, enabled in needed.items():
                widgets[key].configure(state=('readonly' if key == 'slot' else 'normal') if enabled else 'disabled')
            hint.set({'craft': 'Leave XYZ blank for inventory crafting. Count is desired output.', 'harvest': 'Mature wheat, carrots, potatoes or beetroot; carry replanting seeds.', 'place': 'Place a block at XYZ, with existing solid support.', 'mine': 'Mine only the exact expected block at XYZ.', 'fish': 'Stand by water before starting; one fishing attempt.', 'wait': 'Wait for 1–60 seconds.', 'activate': 'Use a specified door, gate, button or lever.', 'deposit': 'Transfer ordinary items to your container at XYZ.', 'withdraw': 'Retrieve ordinary items from your container at XYZ.'}.get(kind, 'Select an action and fill the enabled fields.'))
        fields['kind'].trace_add('write', changed)
        changed()
        listing = tk.Listbox(frame, height=8)
        listing.pack(fill='both', expand=True, pady=4)
        def refresh():
            listing.delete(0, 'end')
            for i, step in enumerate(steps):
                listing.insert('end', f"{i+1}. {step['kind']}  " + '  '.join(f'{k}: {v}' for k, v in step.items() if k != 'kind'))
        def add():
            if len(steps) >= 128:
                messagebox.showerror('Jobs', 'Maximum 128 steps.', parent=window)
                return
            step = {'kind': fields['kind'].get()}
            for key in ('point', 'item', 'count', 'slot'):
                if str(widgets[key]['state']) != 'disabled' and fields[key].get().strip():
                    step[key] = fields[key].get().strip()
            steps.append(step)
            refresh()
        def remove():
            selection = listing.curselection()
            if selection:
                steps.pop(selection[0])
                refresh()
        def load():
            path = filedialog.askopenfilename(parent=window, filetypes=[('JSON', '*.json')])
            if not path:
                return
            try:
                if Path(path).stat().st_size > 65536:
                    raise ValueError('Plan is too large')
                data = json.loads(Path(path).read_text())
                if not isinstance(data, list) or not 1 <= len(data) <= 128 or any(not isinstance(s, dict) or s.get('kind') not in kinds for s in data):
                    raise ValueError('Invalid plan')
                steps[:] = data
                refresh()
            except (OSError, ValueError) as error:
                messagebox.showerror('Jobs', str(error), parent=window)
        def save():
            path = filedialog.asksaveasfilename(parent=window, defaultextension='.json', filetypes=[('JSON', '*.json')])
            if path:
                try:
                    Path(path).write_text(json.dumps(steps, indent=2) + '\n')
                except OSError as error:
                    messagebox.showerror('Jobs', str(error), parent=window)
        bar = ttk.Frame(frame)
        bar.pack(fill='x')
        for title, fn in (('Add step', add), ('Remove step', remove), ('Load plan', load), ('Save plan', save)):
            ttk.Button(bar, text=title, command=fn).pack(side='left', padx=3)
        permission = tk.BooleanVar(value=False)
        ttk.Checkbutton(frame, text='Authorized job area', variable=permission).pack(anchor='w', pady=6)
        def start(queued=False):
            if not steps or not permission.get():
                messagebox.showerror('Jobs', 'Add steps and confirm permission.', parent=window)
                return
            action = 'workforce-add' if queued else 'jobs-start'
            if self.send(action, name=name, steps=steps, permission=True) is not None:
                window.destroy()
        actions = ttk.Frame(frame)
        actions.pack(fill='x')
        ttk.Button(actions, text='Add to fleet', command=lambda: start(True)).pack(side='left')
        ttk.Button(actions, text='Run now', command=start).pack(side='right')

    def area_dialog(self, name):
        def submit(data):
            if not data['permission']:
                raise ValueError('Confirm permission first')
            return self.send('workforce-add' if data['queued'] else 'jobs-start', name=name, permission=True, area={
                'kind': data['kind'], 'from': data['from'], 'to': data['to'], 'item': data['item']})
        self.form_dialog('Area job', [('Action (inspect / mine-match / harvest-match)', 'kind', 'inspect'),
                        ('First corner X Y Z', 'from', ''), ('Other corner X Y Z', 'to', ''),
                        ('Block ID for mining', 'item', 'stone')], submit,
                        [('Add to fleet queue', 'queued', True), ('Authorized area', 'permission', False)])

    def blueprint_dialog(self, name):
        path = filedialog.askopenfilename(filetypes=[('Schematics', '*.json *.litematic *.schem *.schm *.nbt')])
        if not path:
            return
        try:
            plan = read_blueprint(path)
        except (OSError, ValueError, KeyError, TypeError, IndexError, AttributeError) as error:
            messagebox.showerror('Blueprint', str(error))
            return
        window = tk.Toplevel(self.root)
        window.title('Construction - ' + Path(path).name)
        window.transient(self.root)
        window.geometry('620x650')
        frame = ttk.Frame(window, padding=12)
        frame.pack(fill='both', expand=True)
        blocks = plan['blocks']
        unsupported = plan['unsupported']
        batches = (len(blocks) + BATCH_SIZE - 1) // BATCH_SIZE
        ttk.Label(frame, text=f"{plan['format']} | {len(blocks):,} supported blocks | {batches} batches").pack(anchor='w')
        summary = ttk.Treeview(frame, columns=('block', 'count'), show='headings', height=9)
        summary.heading('block', text='Material')
        summary.heading('count', text='Quantity')
        summary.column('block', width=380)
        summary.column('count', width=100, anchor='e')
        summary.pack(fill='both', expand=True, pady=6)
        for item, count in materials(blocks).most_common():
            summary.insert('', 'end', values=(item, count))
        if unsupported:
            ttk.Label(frame, text='Unsupported: ' + ', '.join(f'{k} ({v})' for k,v in unsupported.items()), wraplength=560).pack(anchor='w')
        form = ttk.Frame(frame)
        form.pack(fill='x')
        origin = tk.StringVar()
        supply = tk.StringVar()
        source_storage = tk.StringVar()
        rotation = tk.StringVar(value='0')
        mirror = tk.StringVar(value='none')
        batch = tk.StringVar(value='1')
        for row, (label, variable) in enumerate((('Origin X Y Z',origin), ('Supply chest X Y Z (optional)',supply))):
            ttk.Label(form, text=label).grid(row=row, column=0, sticky='w', pady=3)
            ttk.Entry(form, textvariable=variable).grid(row=row, column=1, sticky='ew')
        ttk.Label(form,text='Deliver from named storage (optional)').grid(row=2,column=0,sticky='w',pady=3)
        ttk.Combobox(form,textvariable=source_storage,values=('',*[row['label'] for row in self.storage_locations]),state='readonly').grid(row=2,column=1,sticky='ew')
        for row, (label, variable, values) in enumerate((('Rotation',rotation,('0','90','180','270')),('Mirror',mirror,('none','left_right','front_back')),('Batch',batch,tuple(map(str,range(1,batches+1))))), start=3):
            ttk.Label(form,text=label).grid(row=row,column=0,sticky='w',pady=3)
            ttk.Combobox(form,textvariable=variable,values=values,state='readonly').grid(row=row,column=1,sticky='ew')
        form.columnconfigure(1,weight=1)
        permission = tk.BooleanVar(value=False)
        ttk.Checkbutton(frame,text='Authorized build and supply area',variable=permission).pack(anchor='w',pady=5)

        def selected_plan():
            if unsupported:
                raise ValueError('Unsupported states must be corrected before building')
            if not permission.get():
                raise ValueError('Confirm build area first')
            n = int(batch.get())
            if not 1 <= n <= batches:
                raise ValueError('Invalid batch')
            ordered = transformed(blocks,int(rotation.get()),mirror.get())
            point = [int(v) for v in origin.get().split()]
            if len(point) != 3:
                raise ValueError('Enter origin X Y Z')
            # Validate the entire transformed plan, not just this batch.
            for b in ordered:
                x,y,z = [v+p for v,p in zip(b['point'],point)]
                if abs(x)>29999984 or abs(z)>29999984 or not -64<=y<=319:
                    raise ValueError('Build exceeds world bounds')
            result = {'origin':point,'blocks':ordered[(n-1)*BATCH_SIZE:n*BATCH_SIZE]}
            if supply.get().strip():
                chest = [int(v) for v in supply.get().split()]
                if len(chest)!=3 or abs(chest[0])>29999984 or abs(chest[2])>29999984 or not -64<=chest[1]<=319:
                    raise ValueError('Invalid supply chest')
                if any([v+p for v,p in zip(b['point'],point)]==chest for b in ordered):
                    raise ValueError('Supply chest overlaps build')
                result['supply'] = chest
            return result

        def submit(queued):
            try:
                result=selected_plan()
                if self.send('workforce-add' if queued else 'jobs-start',name=name,permission=True,
                             label=f'{Path(path).stem[:42]} {batch.get()}/{batches}',blueprint=result) is not None:
                    window.destroy()
            except (ValueError,OSError) as error:
                messagebox.showerror('Construction',str(error),parent=window)

        def create_project():
            try:
                selected_plan()
                workers = list(self.tree.selection())
                if not workers:
                    raise ValueError('Select construction workers in the fleet list')
                ordered = transformed(blocks, int(rotation.get()), mirror.get())
                point = [int(v) for v in origin.get().split()]
                chest = [int(v) for v in supply.get().split()] if supply.get().strip() else None
                source = source_storage.get()
                destination = None
                if source:
                    if chest is None:
                        raise ValueError('Enter the indexed supply chest coordinates for delivery')
                    source_row = next((row for row in self.storage_locations if row['label'] == source), None)
                    destination = next((row for row in self.storage_locations if row['point'] == chest and
                                        source_row and row['server'] == source_row['server']), None)
                    if destination is None or destination['label'] == source:
                        raise ValueError('Index the supply chest as a different Warehouse location')
                    if any(f"{self.rows[worker]['host']}:{self.rows[worker]['port']}" != source_row['server'] for worker in workers):
                        raise ValueError('Selected workers must use the storage server')
                    if not any('builder' in self.rows[worker].get('capabilities', []) for worker in workers):
                        raise ValueError('Select a Builder worker')
                    if not any(set(self.rows[worker].get('capabilities', [])) & {'supply','logistics'} for worker in workers):
                        raise ValueError('Select a Supply or Logistics worker')
                tasks = []
                build_ids = []
                for index in range(0, len(ordered), BATCH_SIZE):
                    batch_blocks = ordered[index:index+BATCH_SIZE]
                    blueprint = {'origin': point, 'blocks': batch_blocks}
                    if chest is not None:
                        blueprint['supply'] = chest
                    dependencies = [tasks[-1]['id']] if source and tasks else []
                    if source:
                        for item, needed in materials(batch_blocks).items():
                            for offset in range(0, needed, 64):
                                task_id = f'deliver-{len(tasks)+1}'
                                tasks.append({'id': task_id, 'label': f'Deliver {item}', 'dependencies': dependencies,
                                              'timeoutMs': 600000,
                                              'delivery': {'source': source, 'destination': destination['label'],
                                                           'item': item, 'count': min(64, needed-offset)}})
                                dependencies = [task_id]
                    tasks.append({'id': f'batch-{index//BATCH_SIZE+1}', 'label': f'Build batch {index//BATCH_SIZE+1}',
                                  'requires': ['builder'], 'dependencies': dependencies, 'timeoutMs': 3600000,
                                  'blueprint': blueprint})
                    build_ids.append(tasks[-1]['id'])
                    if len(tasks) > 128:
                        raise ValueError('Mission exceeds 128 stages; use smaller projects or prefill the supply chest')
                for index in range(0, len(ordered), BATCH_SIZE):
                    batch_blocks = ordered[index:index+BATCH_SIZE]
                    steps = [{'kind':'verify', 'point':[v+p for v,p in zip(block['point'],point)],
                              'item':block['item']} for block in batch_blocks]
                    tasks.append({'id':f'verify-{index//BATCH_SIZE+1}', 'label':f'Verify batch {index//BATCH_SIZE+1}',
                                  'requires':['builder'], 'dependencies':build_ids, 'timeoutMs':3600000, 'steps':steps})
                    if len(tasks) > 128:
                        raise ValueError('Mission exceeds 128 stages; use smaller projects or prefill the supply chest')
                if self.send('mission-engine-create', permission=True, label=Path(path).stem[:60],
                             workers=workers, tasks=tasks) is not None:
                    window.destroy()
            except (ValueError, OSError) as error:
                messagebox.showerror('Construction', str(error), parent=window)

        def export():
            dest=filedialog.asksaveasfilename(parent=window,defaultextension='.json',filetypes=[('JSON','*.json')])
            if dest:
                try:
                    Path(dest).write_text(json.dumps({'materials':dict(materials(blocks)), 'unsupported':unsupported},indent=2)+'\n')
                except OSError as error:
                    messagebox.showerror('Construction',str(error),parent=window)
        bar=ttk.Frame(frame)
        bar.pack(fill='x',pady=6)
        ttk.Button(bar,text='Export materials',command=export).pack(side='left')
        ttk.Button(bar,text='Create mission',command=create_project,state='disabled' if unsupported else 'normal').pack(side='left',padx=3)
        ttk.Button(bar,text='Queue batch',command=lambda:submit(True),state='disabled' if unsupported else 'normal').pack(side='right',padx=3)
        ttk.Button(bar,text='Run batch',command=lambda:submit(False),state='disabled' if unsupported else 'normal').pack(side='right',padx=3)

    def saved_job(self, data, name):
        if not data:
            messagebox.showinfo('Saved job', 'No saved job for this account.')
            return
        steps = data['steps']
        done = data['done']
        if done >= len(steps):
            messagebox.showinfo('Saved job', 'Job completed.')
            return
        uncertain = data.get('inFlight', False)
        text = f"{data['state']}: {done}/{len(steps)} confirmed\nNext action: {steps[done]}"
        if uncertain:
            text += '\nThis action may have partially executed. Inspect the game before proceeding.\nResume will skip this action, not retry it.'
        if self.rows.get(name, {}).get('state') != 'online':
            messagebox.showinfo('Saved job', text)
            return
        if messagebox.askyesno('Saved job', text + '\nResume remaining actions in your authorized area?'):
            self.send('jobs-start', name=name, resume=True, skipUncertain=uncertain, permission=True)

    def ai_dialog(self, name):
        def submit(data):
            if not data['permission'] or not data['participants'].strip():
                messagebox.showerror('AI chat', 'Confirm permission and enter approved participants.')
                return False
            return self.send('ai-start', name=name, **data) is not None
        self.form_dialog('Enable AI chat', [('Prefix', 'prefix', '!qbastyAI'), ('Ollama model', 'model', 'qwen2.5:7b'),
                         ('Approved participants (comma separated)', 'participants', '')], submit,
                         [('AI chat permitted by server and participants', 'permission', False),
                          ('Learn slang and remember replies locally', 'remember', False)])

    def draft_dialog(self):
        self.form_dialog('Generate reply', [('Question', 'question', ''), ('Ollama model', 'model', 'qwen2.5:7b')],
                         lambda data: self.send('ai-draft', **data) is not None,
                         [('Recall and save reply', 'remember', False)])

    def teach_dialog(self):
        self.form_dialog('Teach AI', [('Topic', 'topic', ''), ('Note', 'note', '')],
                         lambda data: self.send('ai-teach', **data) is not None)

    def clear_memory(self):
        if messagebox.askyesno('Memory', 'Delete AI replies, notes and learned slang?'):
            self.send('ai-clear')

    def route_dialog(self, name):
        self.form_dialog('Travel route', [('X Y Z; X Y Z; ... (up to twenty)', 'points', '')],
                         lambda data: self.send('route', name=name, **data) is not None if data['permission'] else False,
                         [('Automated travel permitted', 'permission', False)])

    def show_memory(self, data):
        window = tk.Toplevel(self.root)
        window.title('AI memory')
        window.geometry('760x440')
        tabs = ttk.Notebook(window)
        tabs.pack(fill='both', expand=True)
        for title, lines in [('Replies', [f"{r['created']} | {r['topic']}\n{r['reply']}\n" for r in data['replies']]),
                             ('Notes', [f"{r['topic']}: {r['note']}" for r in data['facts']]),
                             ('Slang', [f"{r['word']}: {r['count']}" for r in data['style']])]:
            panel = ttk.Frame(tabs)
            tabs.add(panel, text=title)
            text = tk.Text(panel, wrap='word')
            scrollbar = ttk.Scrollbar(panel, orient='vertical', command=text.yview)
            text.configure(yscrollcommand=scrollbar.set)
            scrollbar.pack(side='right', fill='y')
            text.pack(fill='both', expand=True)
            text.insert('end', '\n'.join(lines) or 'Empty')
            text.configure(state='disabled')

    def arena_dialog(self, name):
        dialog = tk.Toplevel(self.root)
        dialog.title('Arena settings')
        dialog.transient(self.root)
        dialog.grab_set()
        frame = ttk.Frame(dialog, padding=12)
        frame.pack(fill='both', expand=True)
        opponents = tk.StringVar()
        supply = tk.StringVar()
        permission = tk.BooleanVar()
        ai = tk.BooleanVar(value=False)
        fly_first = tk.BooleanVar(value=False)
        model = tk.StringVar(value='qwen2.5:7b')
        ttk.Label(frame, text='Participating opponents (comma separated)').pack(anchor='w')
        ttk.Entry(frame, textvariable=opponents, width=42).pack(fill='x', pady=4)
        ttk.Label(frame, text='Supply chest X Y Z (optional)').pack(anchor='w')
        ttk.Entry(frame, textvariable=supply).pack(fill='x', pady=4)
        ttk.Checkbutton(frame, text='Arena and participants authorized', variable=permission).pack(anchor='w')

        ttk.Checkbutton(frame, text='Use local Ollama strategy', variable=ai).pack(anchor='w')
        ttk.Entry(frame, textvariable=model).pack(fill='x', pady=4)
        ttk.Checkbutton(frame, text='Fly to Movement XYZ before arena', variable=fly_first).pack(anchor='w')

        def start():
            if not permission.get() or not opponents.get().strip():
                messagebox.showerror('BlockFleet', 'Confirm permission and enter opponents.', parent=dialog)
                return
            data = dict(name=name, opponents=opponents.get(), supply=supply.get(), permission=True, ai=ai.get(), model=model.get())
            if fly_first.get():
                data.update({axis: entry.get().strip() for axis, entry in self.coords.items()})
                data['rockets'] = self.rockets.get()
            self.send('mission-start' if fly_first.get() else 'arena-start', **data)
            dialog.destroy()

        ttk.Button(frame, text='Start', command=start).pack(anchor='e', pady=(8, 0))

    def read(self, stream):
        for line in stream:
            try:
                event = json.loads(line)
                if not isinstance(event, dict):
                    raise ValueError()
            except ValueError:
                event = {'event': 'log', 'message': line.rstrip()}
            self.events.put(event)

    def log(self, message):
        self.output.configure(state='normal')
        self.output.insert('end', str(message) + '\n')
        if int(self.output.index('end-1c').split('.')[0]) > 1200:
            self.output.delete('1.0', '200.0')
        if self.auto_scroll.get():
            self.output.see('end')
        self.output.configure(state='disabled')

    def refresh(self, rows):
        states = {row['name']: (row['state'], row.get('phase', '')) for row in rows}
        for name, state in states.items():
            if self.monitor_states.get(name) != state:
                self.monitor('worker', name=name, state=state[0], phase=state[1])
        self.monitor_states = states
        self.rows = {row['name']: row for row in rows}
        online = sum(row['state'] == 'online' for row in rows)
        working = sum(bool(row.get('task')) for row in rows if row['state'] == 'online')
        self.summary.set(f'{online}/{len(rows)} online  ·  {working} active tasks')
        query = self.search.get().strip().casefold()
        filter_name = self.account_filter.get()
        visible = {}
        for name, row in self.rows.items():
            state = row['state']
            if query not in (name + ' ' + row['host']).casefold():
                continue
            if filter_name == 'Online' and state != 'online':
                continue
            if filter_name == 'Offline' and state != 'offline':
                continue
            if filter_name == 'Connecting' and state in ('online','offline'):
                continue
            visible[name] = row
        selected = self.selected()
        for item in self.tree.get_children():
            if item not in visible:
                self.tree.delete(item)
        for name, row in visible.items():
            values = (name, row.get('phase', row['state']), f"{row['health']} HP" if row.get('health') is not None else '—')
            tag = 'online' if row['state'] == 'online' else ('offline' if row['state'] == 'offline' else 'working')
            if self.tree.exists(name):
                if tuple(self.tree.item(name, 'values')) != values:
                    self.tree.item(name, values=values, tags=(tag,))
            else:
                self.tree.insert('', 'end', iid=name, values=values, tags=(tag,))
        if selected not in visible and visible:
            self.tree.selection_set(next(iter(visible)))
        self.update_buttons()
        if not visible:
            self.render_telemetry(None)
            self.status.set('No matching accounts' if self.rows else 'No accounts. Add an account to begin.')

    def poll(self):
        if self.closed:
            return
        while True:
            try:
                event = self.events.get_nowait()
            except queue.Empty:
                break
            if event.get('event') == 'log':
                self.log(event['message'])
            elif event.get('event') == 'ready':
                self.controller_ready = True
                self.connection_status.set('Controller ready')
                for button in self.header_buttons:
                    button.configure(state='normal')
                self.update_buttons()
            elif 'ok' in event:
                action = event.get('action')
                if action not in ('list', 'telemetry', 'workforce-list', 'warehouse-list', 'mission-engine-list'):
                    self.monitor('result', action=action, ok=bool(event['ok']))
                if action == 'list':
                    self.pending_list = None
                if action == 'warehouse-list':
                    self.pending_warehouse = None
                if action == 'mission-engine-list':
                    self.pending_missions = None
                if action == 'workforce-list':
                    self.pending_workforce = None
                if action == 'telemetry':
                    pending = self.pending_telemetry
                    self.pending_telemetry = None
                    if event['ok'] and pending == (event.get('id'), self.selected(), self.selection_revision):
                        self.render_telemetry(event['data'])
                dialog = self.add_requests.pop(event.get('id'), None)
                if dialog is not None and dialog.winfo_exists():
                    if event['ok']:
                        dialog.destroy()
                    else:
                        dialog.save_button.configure(state='normal')
                if not event['ok']:
                    self.job_requests.pop(event.get('id'), None)
                    self.chat_requests.pop(event.get('id'), None)
                    self.action_status.set(str(event['error'])[:100])
                    self.log(event['error'])
                    if action not in ('list', 'telemetry', 'workforce-list', 'mission-engine-list', 'warehouse-list'):
                        messagebox.showerror('BlockFleet', event['error'])
                elif action == 'list':
                    self.refresh(event['data'])
                elif action.startswith('warehouse-'):
                    self.render_warehouse(event['data'])
                elif action == 'mission-engine-propose':
                    self.mission_tasks = event['data']['tasks']
                    for key in self.mission_task_tree.get_children(): self.mission_task_tree.delete(key)
                    for i, task in enumerate(self.mission_tasks):
                        step = task['steps'][0]
                        self.mission_task_tree.insert('', 'end', iid=str(i), values=(task['id'], step['kind'],
                            str(step.get('point', '')), ', '.join(task['dependencies'])))
                elif action.startswith('mission-engine-'):
                    self.render_missions(event['data'])
                    if action == 'mission-engine-create':
                        self.mission_tasks = []
                        for key in self.mission_task_tree.get_children(): self.mission_task_tree.delete(key)
                elif action.startswith('workforce-'):
                    self.render_workforce(event['data'])
                elif action == 'transport-diagnose':
                    data = event['data']
                    self.log(f"{data['mode']} transport connected in {data['setupMs']} ms (pre-login test)")
                elif action == 'verification-status':
                    self.show_verification(event['data'])
                elif action.startswith('bulk-'):
                    failed = [row for row in event['data'] if not row['ok']]
                    self.log(f"{action}: {len(event['data'])-len(failed)}/{len(event['data'])} succeeded")
                    for row in failed:
                        self.log(f"{row['name']}: {row['error']}")
                elif action == 'ollama-status':
                    data = event['data']
                    self.log('Ollama models: ' + (', '.join(data['models']) or 'none installed') if data['online'] else 'Ollama unavailable on localhost:11434')
                elif action == 'jobs-saved':
                    name = self.job_requests.pop(event.get('id'), None)
                    if name:
                        self.saved_job(event['data'], name)
                elif action == 'jobs-status':
                    data = event['data']
                    if data:
                        self.log(f"Jobs: {data['state']} ({data['done']}/{data['total']}) {data['error']}")
                        for result in data['results']:
                            self.log(f"{result['kind']}: {result['detail']}")
                    else:
                        self.log('No job queue')
                elif action == 'position':
                    self.log(event['data'])
                elif action == 'arena-stats':
                    self.log('\n'.join(f'{key}: {value}' for key, value in event['data'].items()))
                elif action == 'inventory':
                    self.log('\n'.join(event['data']) or 'Inventory empty')
                elif action == 'ai-draft':
                    self.message.delete(0, 'end')
                    self.message.insert(0, event['data'])
                    self.log('AI draft ready.')
                elif action == 'ai-memory':
                    self.show_memory(event['data'])
                elif action == 'chat':
                    sent = self.chat_requests.pop(event.get('id'), None)
                    if sent == (self.selected(), self.message.get()):
                        self.message.delete(0, 'end')
                if event['ok'] and action not in ('list', 'telemetry', 'workforce-list', 'mission-engine-list', 'warehouse-list'):
                    self.action_status.set(action.replace('-', ' ').capitalize() + ' · OK')
        if self.process.poll() is None:
            if self.pending_list is None:
                self.pending_list = self.send('list')
            if self.pending_warehouse is None and time.monotonic() - self.last_warehouse >= 1.0:
                self.last_warehouse = time.monotonic()
                self.pending_warehouse = self.send('warehouse-list')
            if self.pending_missions is None and time.monotonic() - self.last_missions >= 1.0:
                self.last_missions = time.monotonic()
                self.pending_missions = self.send('mission-engine-list')
            if self.pending_workforce is None and time.monotonic() - self.last_workforce >= 1.0:
                self.last_workforce = time.monotonic()
                self.pending_workforce = self.send('workforce-list')
            if self.pending_telemetry is None and time.monotonic() - self.last_telemetry >= 1.5:
                name = self.selected()
                self.last_telemetry = time.monotonic()
                if name and self.rows.get(name, {}).get('state') == 'online':
                    request = self.send('telemetry', name=name)
                    if request is not None:
                        self.pending_telemetry = (request, name, self.selection_revision)
                else:
                    self.render_telemetry(None)
            self.root.after(500, self.poll)
        else:
            self.controller_ready = False
            self.connection_status.set('Controller stopped')
            for button in [*self.buttons.values(), *self.header_buttons]:
                button.configure(state='disabled')

    def selection_changed(self, _event=None):
        self.selection_revision += 1
        self.update_buttons()
        self.last_telemetry = 0
        self.render_telemetry(None)

    def toggle_watch(self):
        name = self.selected()
        if name and self.rows.get(name, {}).get('state') == 'online':
            self.send('watch', name=name, enabled=self.watch_chat.get())

    def render_telemetry(self, data):
        if not data:
            self.metrics.set('No online worker selected')
            self.map.delete('all')
            self.last_map = None
            self.job_progress.configure(value=0)
            self.health_bar.configure(value=0)
            self.food_bar.configure(value=0)
            self.items.delete(*self.items.get_children())
            return
        self.metrics.set(f"HP {data['health']} / 20   Food {data['food']} / 20   Ping {data['ping']} ms\n"
                         f"{data['dimension']}   {'Flying' if data['flying'] else 'On foot'}\n"
                         + 'XYZ: ' + '  '.join(map(str, data['position'])))
        self.health_bar.configure(value=max(0,min(20,data.get('health') or 0)))
        self.food_bar.configure(value=max(0,min(20,data.get('food') or 0)))
        progress = data.get('job') or {}
        self.job_progress.configure(maximum=max(1, progress.get('total', 1)), value=progress.get('done', 0))
        self.items.delete(*self.items.get_children())
        for item in data['items']:
            self.items.insert('', 'end', values=(item['name'].replace('_', ' '), item['count']))
        terrain = data.get('terrain')
        if terrain == self.last_map:
            return
        self.last_map = terrain
        self.map.delete('all')
        if not isinstance(terrain, dict) or not terrain.get('cells'):
            return
        for i, block in enumerate(terrain['cells']):
            if not block:
                continue
            x, y = (i % 13) * 16, (i // 13) * 16
            rgb = self.block_color(block)
            rng = random.Random(block + str(i))
            for dy in range(0, 16, 4):
                for dx in range(0, 16, 4):
                    shade = rng.randint(-13, 13)
                    color = '#%02x%02x%02x' % tuple(max(0, min(255, v + shade)) for v in rgb)
                    self.map.create_rectangle(x+dx, y+dy, x+dx+4, y+dy+4, fill=color, outline='')
        self.map.create_oval(99, 99, 109, 109, fill='white', outline='#22262b')

    @staticmethod
    def block_color(name):
        palette = [('obsidian', (43, 35, 59)), ('water', (48, 96, 163)), ('lava', (221, 88, 30)),
                   ('grass', (91, 135, 62)), ('leaves', (68, 113, 54)), ('snow', (225, 233, 239)),
                   ('ice', (139, 182, 221)), ('sand', (210, 192, 139)), ('dirt', (120, 87, 62)),
                   ('netherrack', (116, 55, 53)), ('wood', (126, 91, 55)), ('log', (105, 75, 43)),
                   ('planks', (150, 113, 70)), ('bedrock', (63, 65, 69)), ('stone', (126, 128, 132))]
        return next((color for key, color in palette if key in name), (152, 145, 131))

    def close(self):
        if self.closed:
            return
        self.send('exit')
        self.closed = True
        try:
            self.process.wait(timeout=2)
        except subprocess.TimeoutExpired:
            self.process.terminate()
            try:
                self.process.wait(timeout=1)
            except subprocess.TimeoutExpired:
                self.process.kill()
                self.process.wait()
        self.monitor('desktop', state='stopped')
        if self.monitor_file:
            self.monitor_file.close()
        self.root.destroy()


if __name__ == '__main__':
    root = tk.Tk()
    App(root)
    root.mainloop()
