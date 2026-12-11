# Help screenshots

The screenshots in `docs/help/images/` come from a separate, throw-away demo install filled with fictional content
(station "Radio Aurora"). The control-panel table at the top of the repo README uses ten of them too. Never take them from a real station or the dev stack: the repo is public.

1. Start a second stack next to the dev one (own volumes, own port):

   ```bash
   WEBSERVER_HOST_PORT=8200 WEBSERVER_HTTPS_PORT=8243 PUBLIC_BASE_URL=http://localhost:8200 \
     docker compose -p spectado-demo -f docker-compose.yml up -d --build
   ```

   The dev compose's `api-migrate` does not seed: create the admin once with the package's `db:seed` (admin
   username/password from `.env`, `SEED_ADMIN_RESET_PASSWORD=true`) inside the demo api builder image.
2. `./gen_media.sh` (needs ffmpeg on the host) generates the audio and covers listed in `songs.txt` into `media/`
   (or `$DEMO_MEDIA_DIR`), then `python3 seed_demo.py` fills the demo stack through its api.
3. In Safari, enable **Settings → Developer → Allow JavaScript from Apple Events**, open a new window, sign in to
   `http://localhost:8200/manage/`, and size it to a 1440×900 viewport
   (`tell application "Safari" to set bounds of front window to {40, 40, 1480, 1020}`).
4. `./shot.sh <out.png> <url|-> [js] [wait] [crop|dialog]` captures the front window's viewport; `pages.txt` lists
   the full-page shots. `dialog` crops to the open modal. Blur the focused field before capturing the sign-in page:
   a password manager popup would show your own saved logins.
5. Scale full-page shots to 1600 px wide (`sips --resampleWidth 1600`) and copy them to `docs/help/images/`.
   `helpContent.test.ts` fails on an image no page uses.
6. Remove the demo stack when done: `docker compose -p spectado-demo down -v` (only that project).
