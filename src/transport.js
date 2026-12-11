import net from 'node:net';
import { EventEmitter } from 'node:events';

export function validateNetwork(value = {}) {
  const mode = value.mode || 'direct';
  if (!['direct', 'socks5', 'tor'].includes(mode)) throw new Error('Invalid network mode');
  const timeout = Number(value.timeout ?? (mode === 'tor' ? 60000 : 15000));
  if (!Number.isInteger(timeout) || timeout < 1000 || timeout > 120000) throw new Error('Invalid connection timeout');
  if (mode === 'direct') return {mode, timeout};
  const host = mode === 'tor' ? '127.0.0.1' : String(value.host || '');
  const port = mode === 'tor' ? 9050 : Number(value.port);
  if (!/^[a-zA-Z0-9.-]{1,253}$/.test(host) || !Number.isInteger(port) || port < 1 || port > 65535) throw new Error('Invalid SOCKS5 endpoint');
  if (mode === 'tor' && value.permitted !== true) throw new Error('Confirm destination permits Tor transport');
  return {mode, host, port, timeout, ...(mode === 'tor' ? {permitted:true} : {})};
}

export function connectTransport(client, profile) {
  const network = validateNetwork(profile.network);
  const started = Date.now();
  if (network.mode === 'direct') {
    const socket = net.connect({host:profile.host, port:profile.port});
    socket.setTimeout(network.timeout, () => socket.destroy(new Error('Direct connection timed out')));
    socket.once('connect', () => { socket.setTimeout(0); client.transport = {mode:'direct', setupMs:Date.now()-started}; });
    client.setSocket(socket);
    return;
  }
  const socket = net.connect({host:network.host, port:network.port});
  let failed = false;
  const fail = error => {
    if (failed) return;
    failed = true;
    socket.destroy();
    client.emit('error', new Error(`${network.mode} connection failed: ${error.message}`));
  };
  socket.setTimeout(network.timeout, () => fail(new Error('timed out')));
  socket.once('error', fail);
  socket.once('connect', () => socket.write(Buffer.from([5,1,0])));
  let buffer = Buffer.alloc(0), stage = 'greeting';
  socket.on('data', chunk => {
    buffer = Buffer.concat([buffer,chunk]);
    if (buffer.length > 1024) return fail(new Error('invalid proxy response'));
    if (stage === 'greeting' && buffer.length >= 2) {
      if (buffer[0] !== 5 || buffer[1] !== 0) return fail(new Error('proxy rejected no-auth method'));
      buffer = buffer.subarray(2);
      const address = Buffer.from(profile.host);
      if (address.length < 1 || address.length > 255) return fail(new Error('invalid destination'));
      socket.write(Buffer.concat([Buffer.from([5,1,0,3,address.length]),address,Buffer.from([profile.port >> 8,profile.port & 255])]));
      stage = 'reply';
    }
    if (stage === 'reply' && buffer.length >= 5) {
      if (buffer[0] !== 5 || buffer[1] !== 0) {
        const reasons = ['general failure','connection blocked by proxy rules','network unreachable','host unreachable','connection refused','TTL expired','command unsupported','address type unsupported'];
        return fail(new Error(`proxy refused destination: ${reasons[buffer[1]-1] || `code ${buffer[1]}`}`));
      }
      const length = buffer[3] === 1 ? 10 : buffer[3] === 4 ? 22 : buffer[3] === 3 ? 7 + buffer[4] : 0;
      if (!length) return fail(new Error('invalid proxy response'));
      if (buffer.length < length) return;
      const rest = buffer.subarray(length);
      socket.removeAllListeners('data');
      socket.removeListener('error', fail);
      socket.setTimeout(0);
      if (rest.length) socket.unshift(rest);
      client.transport = {mode:network.mode, setupMs:Date.now()-started};
      client.setSocket(socket);
      client.emit('connect');
      stage = 'connected';
    }
  });
}

export function diagnoseTransport(profile) {
  const network = validateNetwork(profile.network);
  return new Promise((resolve, reject) => {
    const client = new EventEmitter();
    let socket;
    let settled = false;
    const finish = (error, value) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      socket?.destroy();
      if (error) reject(error);
      else resolve(value);
    };
    const timer = setTimeout(() => finish(new Error('Transport diagnostic timed out')), network.timeout + 1000);
    client.setSocket = value => {
      socket = value;
      if (socket.connecting) socket.once('connect', () => client.emit('connect'));
      socket.once('error', error => client.emit('error', error));
    };
    client.once('connect', () => finish(null, client.transport));
    client.once('error', error => finish(error));
    try { connectTransport(client, profile); }
    catch (error) { finish(error); }
  });
}
