const express = require('express');
const http = require('http');
const fs = require('fs');
const path = require('path');
const { Server } = require('socket.io');

const MAX = 200; // 每个房间最多保留/显示的历史消息条数

// 房间配置：ROOMS=1001:密码A,1002:密码B
// 没设置 ROOMS 时，自动用 CHAT_PASSWORD 建一个房间号为 1 的房间
const ROOMS = {};
String(process.env.ROOMS || '').split(',').forEach(item => {
  const i = item.indexOf(':');
  if (i <= 0) return;
  const room = item.slice(0, i).trim();
  const secret = item.slice(i + 1).trim();
  if (room && secret) ROOMS[room] = secret;
});
if (Object.keys(ROOMS).length === 0) ROOMS['1'] = process.env.CHAT_PASSWORD || 'changeme';

const app = express();
const server = http.createServer(app);
const io = new Server(server);
app.use(express.static(path.join(__dirname, 'public')));

let store;
async function initStore() {
  if (process.env.MONGODB_URI) {
    const { MongoClient } = require('mongodb');
    const client = new MongoClient(process.env.MONGODB_URI);
    await client.connect();
    const col = client.db('chat').collection('messages');
    await col.createIndex({ room: 1, time: -1 });
    store = {
      async recent(room) {
        const rows = await col.find({ room }, { projection: { _id: 0 } }).sort({ time: -1 }).limit(MAX).toArray();
        return rows.reverse();
      },
      async add(m) { await col.insertOne({ ...m }); }
    };
    console.log('聊天记录保存在 MongoDB');
  } else {
    const file = path.join(__dirname, 'messages.json');
    let data = {};
    try { data = JSON.parse(fs.readFileSync(file, 'utf8')); } catch {}
    if (Array.isArray(data)) data = {};
    store = {
      async recent(room) { return data[room] || []; },
      async add(m) {
        const list = data[m.room] = data[m.room] || [];
        list.push(m);
        if (list.length > MAX) data[m.room] = list.slice(-MAX);
        fs.writeFile(file, JSON.stringify(data), () => {});
      }
    };
    console.log('聊天记录保存在 messages.json');
  }
  console.log('已配置房间：' + Object.keys(ROOMS).join(', '));
}

// 连接前检查房间号、密码和昵称
io.use((socket, next) => {
  const auth = socket.handshake.auth || {};
  const room = String(auth.room || '').trim();
  if (!room || !Object.prototype.hasOwnProperty.call(ROOMS, room)) return next(new Error('房间号不存在'));
  if (auth.secret !== ROOMS[room]) return next(new Error('密码错误'));
  const name = String(auth.name || '').trim().slice(0, 20);
  if (!name) return next(new Error('请输入昵称'));
  socket.data.name = name;
  socket.data.room = room;
  next();
});

io.on('connection', async (socket) => {
  const { name, room } = socket.data;
  socket.join(room);
  try { socket.emit('history', await store.recent(room)); } catch (e) { console.error(e); }
  io.to(room).emit('system', `${name} 加入了房间 ${room}`);

  socket.on('chat', async (text) => {
    text = String(text || '').trim().slice(0, 500);
    if (!text) return;
    const m = { room, name, text, time: Date.now() };
    try { await store.add(m); } catch (e) { console.error('保存失败', e); }
    io.to(room).emit('chat', m);
  });

  socket.on('disconnect', () => io.to(room).emit('system', `${name} 离开了`));
});

const PORT = process.env.PORT || 3000;
initStore().then(() => {
  server.listen(PORT, '0.0.0.0', () => console.log(`聊天服务器已启动: http://localhost:${PORT}`));
}).catch((e) => { console.error('启动失败：', e); process.exit(1); });
