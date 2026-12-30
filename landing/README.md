# jagAku Landing Page (Service Mandiri)

Folder `landing/` ini berdiri terpisah sepenuhnya dari aplikasi Hub `jagAku` (tanpa mengubah kode aplikasi utama dan tanpa memerlukan instalasi `node_modules` tambahan).

## Menjalankan Service Secara Mandiri

### 1. Menggunakan Script Khusus (`start-landing.sh`)
```bash
chmod +x landing/start-landing.sh
./landing/start-landing.sh start
```

Perintah lain yang tersedia:
- `./landing/start-landing.sh status` — cek status proses & PID
- `./landing/start-landing.sh restart` — muat ulang service
- `./landing/start-landing.sh stop` — hentikan service
- `./landing/start-landing.sh foreground` — jalankan langsung di terminal
- Ubah port default (`3100`) dengan environment variable:
  ```bash
  LANDING_PORT=4000 ./landing/start-landing.sh start
  ```

### 2. Menggunakan PM2 (Terpisah dari `jagaku-hub`)
```bash
cd landing
LANDING_PORT=3100 pm2 start server.mjs --name "jagaku-landing"
pm2 save
```

### 3. Menggunakan `systemd`
Sesuaikan path `WorkingDirectory` dan `ExecStart` di `landing/jagaku-landing.service`, lalu salin ke `/etc/systemd/system/`:
```bash
sudo cp landing/jagaku-landing.service /etc/systemd/system/
sudo systemctl daemon-reload
sudo systemctl enable --now jagaku-landing
```
