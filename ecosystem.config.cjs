// PM2 process file — starts the three bots independently and keeps them alive.
// Usage: pm2 start ecosystem.config.cjs && pm2 save
// Each bot loads discord-bots/.env itself; fill that file before starting.
module.exports = {
  apps: [
    {
      name: 'krynex-setup-bot',
      script: 'setup-bot/index.js',
      cwd: __dirname,
      autorestart: true,
      restart_delay: 5000,
      max_restarts: 50,
      time: true
    },
    {
      name: 'krynex-update-bot',
      script: 'update-bot/index.js',
      cwd: __dirname,
      autorestart: true,
      restart_delay: 5000,
      max_restarts: 50,
      time: true
    },
    {
      name: 'krynex-roblox-bot',
      script: 'roblox-bot/index.js',
      cwd: __dirname,
      autorestart: true,
      restart_delay: 5000,
      max_restarts: 50,
      time: true
    }
  ]
};
