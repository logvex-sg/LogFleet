import { test, mock } from 'node:test';
import assert from 'node:assert/strict';
import net from 'node:net';
import { EventEmitter, once } from 'node:events';
import { connectTransport, validateNetwork } from '../src/transport.js';

function socket() {
  const value=new EventEmitter();
  value.writes=[];
  value.write=data=>value.writes.push(data);
  value.destroy=()=>{};
  value.setTimeout=()=>{};
  value.unshift=()=>{};
  return value;
}
function client() {
  const value=new EventEmitter();
  value.setSocket=socket=>{value.socket=socket;};
  return value;
}

test('SOCKS5 tunnel uses destination hostname and emits connect only on success', async () => {
  const s=socket(), stub=mock.method(net,'connect',()=>s);
  try {
    const c=client();
    connectTransport(c,{host:'example.test',port:25565,network:{mode:'socks5',host:'127.0.0.1',port:1080}});
    s.emit('connect');
    assert.deepEqual([...s.writes[0]],[5,1,0]);
    s.emit('data',Buffer.from([5,0]));
    assert.equal(s.writes[1].subarray(5,17).toString(),'example.test');
    s.emit('data',Buffer.from([5,0,0,1,127,0,0,1,0,0]));
    assert.equal(c.socket,s);
  } finally { stub.mock.restore(); }
});

test('SOCKS5 refusal reports failure without direct fallback', async () => {
  const s=socket(), stub=mock.method(net,'connect',()=>s);
  try {
    const c=client();
    connectTransport(c,{host:'example.test',port:25565,network:{mode:'socks5',host:'127.0.0.1',port:1080}});
    const failure=once(c,'error');
    s.emit('connect'); s.emit('data',Buffer.from([5,255]));
    const [error]=await failure;
    assert.match(error.message,/proxy rejected/);
    assert.equal(c.socket,undefined);
    assert.equal(stub.mock.callCount(),1);
  } finally { stub.mock.restore(); }
});

test('Tor requires explicit permission',()=>{
  assert.throws(()=>validateNetwork({mode:'tor'}),/permits Tor/);
  assert.equal(validateNetwork({mode:'tor',permitted:true}).host,'127.0.0.1');
  assert.equal(validateNetwork({mode:'tor',permitted:true}).timeout,60000);
});

test('Tor diagnostic reports setup latency through SOCKS and closes its socket', async () => {
  const { diagnoseTransport } = await import('../src/transport.js');
  const s=socket(), stub=mock.method(net,'connect',()=>s);
  let closed=false;
  s.destroy=()=>{closed=true;};
  try {
    const pending=diagnoseTransport({host:'example.test',port:25565,network:{mode:'tor',permitted:true,timeout:5000}});
    s.emit('connect');
    s.emit('data',Buffer.from([5,0]));
    s.emit('data',Buffer.from([5,0,0,1,127,0,0,1,0,0]));
    const result=await pending;
    assert.equal(result.mode,'tor');
    assert.ok(result.setupMs>=0);
    assert.equal(closed,true);
    assert.equal(stub.mock.callCount(),1);
  } finally { stub.mock.restore(); }
});
