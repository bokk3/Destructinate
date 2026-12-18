import { defineConfig, type Plugin } from 'vite';

interface DevPeer {
  peerId: string;
  username: string;
  status: 'menu' | 'searching' | 'playing';
  lastSeen: number;
}

interface DevRoom {
  roomId: string;
  roomName: string;
  hostPeerId: string;
  hostName: string;
  status: 'waiting' | 'playing' | 'full';
  targetKos: number;
  playerCount: number;
  maxPlayers: number;
  isQuickMatch: boolean;
  createdAt: number;
  lastSeen: number;
}

function presenceDevPlugin(): Plugin {
  const peers = new Map<string, DevPeer>();
  const rooms = new Map<string, DevRoom>();

  const prune = () => {
    const now = Date.now();
    for (const [id, p] of peers.entries()) {
      if (now - p.lastSeen > 40_000) peers.delete(id);
    }
    for (const [id, r] of rooms.entries()) {
      if (now - r.lastSeen > 50_000) rooms.delete(id);
    }
  };

  const snapshot = () => {
    prune();
    let lookingCount = 0;
    let playingCount = 0;
    for (const p of peers.values()) {
      if (p.status === 'searching') lookingCount += 1;
      else if (p.status === 'playing') playingCount += 1;
    }
    return {
      onlineCount: Math.max(1, peers.size),
      lookingCount,
      playingCount,
      rooms: Array.from(rooms.values())
        .sort((a, b) => b.createdAt - a.createdAt)
        .slice(0, 25),
    };
  };

  return {
    name: 'destructinate-presence-dev',
    configureServer(server) {
      server.middlewares.use('/api/presence', (req, res) => {
        res.setHeader('Content-Type', 'application/json');
        res.setHeader('Cache-Control', 'no-store');

        if (req.method === 'POST') {
          let body = '';
          req.on('data', (chunk) => {
            body += chunk;
          });
          req.on('end', () => {
            try {
              const data = JSON.parse(body || '{}') as {
                peerId?: string;
                username?: string;
                status?: 'menu' | 'searching' | 'playing' | 'leave';
                action?: string;
                roomData?: Partial<DevRoom>;
              };
              const peerId = (data.peerId || '').toLowerCase();
              if (/^dst3d-[a-z0-9]{3,20}$/.test(peerId)) {
                const now = Date.now();
                if (data.status === 'leave' || data.action === 'close_room' || data.action === 'ROOM_CLOSED') {
                  if (data.status === 'leave') peers.delete(peerId);
                  rooms.delete(peerId);
                } else {
                  peers.set(peerId, {
                    peerId,
                    username: (data.username || 'Hero').slice(0, 20),
                    status: data.status === 'searching' || data.status === 'playing' ? data.status : 'menu',
                    lastSeen: now,
                  });
                  if (data.action === 'create_room' || data.action === 'update_room') {
                    const rd = data.roomData ?? {};
                    const maxP = Math.max(2, Math.min(4, Number(rd.maxPlayers) || 4));
                    const countP = Math.max(1, Math.min(maxP, Number(rd.playerCount) || 1));
                    rooms.set(peerId, {
                      roomId: peerId,
                      roomName: (rd.roomName || `${data.username || 'Hero'}'s Arena`).slice(0, 32),
                      hostPeerId: peerId,
                      hostName: (data.username || 'Hero').slice(0, 20),
                      status: countP >= maxP ? 'full' : rd.status === 'playing' ? 'playing' : 'waiting',
                      targetKos: [3, 5, 10].includes(Number(rd.targetKos)) ? Number(rd.targetKos) : 5,
                      playerCount: countP,
                      maxPlayers: maxP,
                      isQuickMatch: rd.isQuickMatch === true,
                      createdAt: rooms.get(peerId)?.createdAt ?? now,
                      lastSeen: now,
                    });
                  }
                }
              }
              res.end(JSON.stringify(snapshot()));
            } catch {
              res.statusCode = 400;
              res.end(JSON.stringify({ error: 'Invalid JSON' }));
            }
          });
        } else {
          res.end(JSON.stringify(snapshot()));
        }
      });
    },
  };
}

export default defineConfig({
  plugins: [presenceDevPlugin()],
  build: {
    target: 'es2022',
    outDir: 'dist',
    sourcemap: false,
    chunkSizeWarningLimit: 700,
    rollupOptions: {
      output: {
        manualChunks: {
          three: ['three'],
          peerjs: ['peerjs'],
        },
      },
    },
  },
  server: {
    host: true,
    proxy: {
      '/api/score': { target: 'http://127.0.0.1:8787', changeOrigin: true },
      '/api/leaderboard': { target: 'http://127.0.0.1:8787', changeOrigin: true },
      '/api/profile': { target: 'http://127.0.0.1:8787', changeOrigin: true },
      '/api/health': { target: 'http://127.0.0.1:8787', changeOrigin: true },
    },
  },
});
