const express = require('express');
const http = require('http');
const fs = require('fs');
const path = require('path');
const { Server } = require('socket.io');

const PASSWORD = process.env.CHAT_PASSWORD || 'changeme';
const MAX = 200; // 最多保留/显示的历史消息条数

const app = express();
const server = http.createServer(app);
const io = new Server(server);
app.use(express.static(path.join(__dirname, 'public')));

let store;
async function initStore() {
  if (process.env.MONGODB_URI) {
    // 云端数据库：服务器重启、重新部署后记录也不会丢
    const { MongoClient } = require('mongodb');
    const client = new MongoClient(process.env.MONGODB_URI);
    await client.connect();
    const col = client.db('chat').collection('messages');
    store = {
      async recent() {
        const rows = await col.find({}, { projection: { _id: 0 } }).sort({ time: -1 }).limit(MAX).toArray();
        return rows.reverse();
      },
      async add(m) { await col.insertOne({ ...m }); }
    };
    console.log('聊天记录保存在 MongoDB');
  } else {
    // 本地文件：适合在自己电脑上测试
    const file = path.join(__dirname, 'messages.json');
    let msgs = [];
    try { msgs = JSON.parse(fs.readFileSync(file, 'utf8')); } catch {}
    store = {
      async recent() { return msgs; },
      async add(m) {
        msgs.push(m);
        if (msgs.length > MAX) msgs = msgs.slice(-MAX);
        fs.writeFile(file, JSON.stringify(msgs), () => {});
      }
    };
    console.log('聊天记录保存在 messages.json');
  }
}

// 连接前检查密码和昵称
io.use((socket, next) => {
  const auth = socket.handshake.auth || {};
  if (auth.password !== PASSWORD) return next(new Error('密码错误'));
  const name = String(auth.name || '').trim().slice(0, 20);
  if (!name) return next(new Error('请输入昵称'));
  socket.data.name = name;
  next();
});

io.on('connection', async (socket) => {
  const name = socket.data.name;
  try { socket.emit('history', await store.recent()); } catch (e) { console.error(e); }
  io.emit('system', `${name} 加入了聊天`);

  socket.on('chat', async (text) => {
    text = String(text || '').trim().slice(0, 500);
    if (!text) return;
    const m = { name, text, time: Date.now() };
    try { await store.add(m); } catch (e) { console.error('保存失败', e); }
    io.emit('chat', m);
  });

  socket.on('disconnect', () => io.emit('system', `${name} 离开了`));
});

const PORT = process.env.PORT || 3000;
initStore().then(() => {
  server.listen(PORT, '0.0.0.0', () => console.log(`聊天服务器已启动: http://localhost:${PORT}`));
}).catch((e) => { console.error('启动失败：', e); process.exit(1); });
