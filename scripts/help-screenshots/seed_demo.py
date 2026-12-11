#!/usr/bin/env python3
"""Seeds the separate `spectado-demo` stack (http://localhost:8200) with fictional demo content for the help
screenshots. Idempotent-ish: skips entities whose name already exists. Never prints passwords."""
import json, os, secrets, string, sys, uuid, urllib.request, http.cookiejar
from datetime import datetime, timedelta, timezone

BASE = "http://localhost:8200/api"
HERE = os.path.dirname(os.path.abspath(__file__))
MEDIA = os.environ.get("DEMO_MEDIA_DIR", os.path.join(HERE, "media"))
ENV = os.path.join(HERE, "..", "..", ".env")

env = {}
for line in open(ENV):
    if "=" in line and not line.lstrip().startswith("#"):
        k, v = line.rstrip("\n").split("=", 1)
        env[k.strip()] = v.strip().strip('"').strip("'")

jar = http.cookiejar.CookieJar()
opener = urllib.request.build_opener(urllib.request.HTTPCookieProcessor(jar))


def call(method, path, body=None, files=None, fields=None):
    headers = {}
    data = None
    if files is not None or fields is not None:
        boundary = uuid.uuid4().hex
        parts = []
        for k, v in (fields or {}).items():
            parts.append(f'--{boundary}\r\nContent-Disposition: form-data; name="{k}"\r\n\r\n{v}\r\n'.encode())
        for k, (fn, ctype) in (files or {}).items():
            with open(fn, "rb") as f:
                content = f.read()
            parts.append(
                f'--{boundary}\r\nContent-Disposition: form-data; name="{k}"; filename="{os.path.basename(fn)}"\r\n'
                f"Content-Type: {ctype}\r\n\r\n".encode() + content + b"\r\n"
            )
        parts.append(f"--{boundary}--\r\n".encode())
        data = b"".join(parts)
        headers["Content-Type"] = f"multipart/form-data; boundary={boundary}"
    elif body is not None:
        data = json.dumps(body).encode()
        headers["Content-Type"] = "application/json"
    req = urllib.request.Request(BASE + path, data=data, method=method, headers=headers)
    try:
        with opener.open(req) as r:
            raw = r.read()
            return json.loads(raw) if raw else None
    except urllib.error.HTTPError as e:
        msg = e.read().decode(errors="replace")[:400]
        raise SystemExit(f"{method} {path} -> {e.code}: {msg}")


call("POST", "/auth/login", {"username": env["SEED_ADMIN_USERNAME"], "password": env["SEED_ADMIN_PASSWORD"]})

# --- Station settings -------------------------------------------------------------------------
call("PATCH", "/settings/station", fields={
    "name": "Radio Aurora",
    "description": "Feel-good pop, indie and chill around the clock. A fictional demo station.",
    "links": json.dumps([
        {"platform": "WEBSITE", "url": "https://radio-aurora.example.com"},
        {"platform": "INSTAGRAM", "url": "https://instagram.example.com/radioaurora"},
        {"platform": "EMAIL", "url": "mailto:studio@radio-aurora.example.com"},
    ]),
    "timeFormat": "24h",
    "timeZone": "Europe/Prague",
    "queuePlanningHorizonMinutes": "240",
    "defaultMixInDurationMs": "4000",
    "defaultMixOutDurationMs": "4000",
})
call("PATCH", "/settings/separation-rules",
     {"artistSeparationMinutes": 45, "albumSeparationMinutes": 60, "songSeparationMinutes": 180})

# --- Categories -------------------------------------------------------------------------------
cats = {c["name"]: c["id"] for c in call("GET", "/library/categories")}
for name in ["Pop Hits", "Indie & Alternative", "Chill", "Classics", "Morning Show"]:
    if name not in cats:
        cats[name] = call("POST", "/library/categories", {"name": name})["id"]

# --- Songs ------------------------------------------------------------------------------------
song_cats = {
    1: ["Pop Hits"], 2: ["Pop Hits", "Morning Show"], 3: ["Chill"], 4: ["Pop Hits"], 5: ["Indie & Alternative"],
    6: ["Pop Hits", "Morning Show"], 7: ["Chill"], 8: ["Indie & Alternative"], 9: ["Indie & Alternative"],
    10: ["Classics"], 11: ["Pop Hits", "Morning Show"], 12: ["Chill"], 13: ["Pop Hits"], 14: ["Classics"],
    15: ["Indie & Alternative", "Chill"], 16: ["Chill"], 17: ["Morning Show"], 18: ["Indie & Alternative"],
    19: ["Pop Hits"], 20: ["Chill", "Classics"], 21: ["Morning Show", "Indie & Alternative"], 22: ["Classics"],
    23: ["Classics"], 24: ["Classics", "Chill"],
}
rights = {
    1: {"composer": "Anna Lindqvist; Tomas Berg", "lyricist": "Anna Lindqvist", "publisher": "Northbound Music Publishing", "isrc": "XX-A01-21-00001"},
    2: {"composer": "Mila Vance", "lyricist": "Mila Vance", "publisher": "Bright Side Songs", "isrc": "XX-A01-22-00002"},
    6: {"composer": "J. Carter; L. Moss", "publisher": "Sunny Days Music", "isrc": "XX-A01-22-00006"},
    14: {"composer": "Nora Fields", "lyricist": "Nora Fields", "publisher": "Fieldnotes Publishing", "isrc": "XX-A01-16-00014"},
}
existing_songs = {s["title"] for s in call("GET", "/library/songs?limit=200").get("items", [])} \
    if isinstance(call("GET", "/library/songs?limit=200"), dict) else {s["title"] for s in call("GET", "/library/songs")}
for line in open(os.path.join(HERE, "songs.txt")):
    if not line.strip():
        continue
    n, dur, f1, f2, f3, title, artist, album, year, c0, c1 = line.rstrip("\n").split("|")
    n = int(n)
    if title in existing_songs:
        continue
    files = {"file": (os.path.join(MEDIA, f"song{n}.mp3"), "audio/mpeg")}
    if c0:
        files["coverArt"] = (os.path.join(MEDIA, f"cover{n}.png"), "image/png")
    song = call("POST", "/library/songs", files=files, fields={
        "title": title, "artist": artist, "album": album,
        "categoryIds": json.dumps([cats[c] for c in song_cats[n]]),
        "tags": json.dumps(["demo"] + (["upbeat"] if n % 3 == 0 else [])),
    })
    extra = {"year": year, **rights.get(n, {})}
    call("PATCH", f"/library/songs/{song['id']}", fields=extra)

# --- Jingles, ads, voice tracks ---------------------------------------------------------------
def titles(path):
    r = call("GET", path)
    items = r.get("items", r) if isinstance(r, dict) else r
    return {x["title"]: x["id"] for x in items}

jingles = titles("/library/jingles")
for fn, title, jtype in [("jingle1.mp3", "Radio Aurora Station ID", "STATION_ID"),
                         ("jingle2.mp3", "Top of the Hour", "STATION_ID"),
                         ("jingle3.mp3", "Sweeper - More Music", "SWEEPER"),
                         ("jingle4.mp3", "Promo - Weekend Vibes", "PROMO")]:
    if title not in jingles:
        jingles[title] = call("POST", "/library/jingles", files={"file": (os.path.join(MEDIA, fn), "audio/mpeg")},
                              fields={"title": title, "type": jtype, "tags": json.dumps(["demo"]),
                                      "categoryIds": json.dumps([])})["id"]

now = datetime.now(timezone.utc).replace(microsecond=0)
iso = lambda d: d.strftime("%Y-%m-%dT%H:%M:%S.000Z")
ads = titles("/library/ads")
for fn, title in [("ad1.mp3", "Green Leaf Bakery"), ("ad2.mp3", "Northside Bike Repair")]:
    if title not in ads:
        ads[title] = call("POST", "/library/ads", files={"file": (os.path.join(MEDIA, fn), "audio/mpeg")},
                          fields={"title": title, "activeFrom": iso(now - timedelta(days=7)),
                                  "activeUntil": iso(now + timedelta(days=60))})["id"]

vts = titles("/library/voice-tracks")
for fn, title in [("vt1.mp3", "Morning greeting - Eva"), ("vt2.mp3", "Weather and traffic intro")]:
    if title not in vts:
        vts[title] = call("POST", "/library/voice-tracks", files={"file": (os.path.join(MEDIA, fn), "audio/mpeg")},
                          fields={"title": title})["id"]

# --- Clock wheels -----------------------------------------------------------------------------
def step(kind, cat=None, strategy="LEAST_RECENTLY_PLAYED"):
    return {"mediaKind": kind, "selectionStrategy": strategy, "categoryId": cats[cat] if cat else None, "tag": None,
            "podcastId": None, "podcastSelection": None, "skipIfAlreadyPlayed": False}

wheels = {w["name"]: w for w in call("GET", "/clock-wheels")}
WEEKDAYS = [1, 2, 3, 4, 5]
ALLDAYS = [0, 1, 2, 3, 4, 5, 6]
wheel_defs = [
    ("Daytime", [{"weekdays": WEEKDAYS, "startTime": "09:00", "endTime": "19:00"}],
     [step("JINGLE", None, "RANDOM"), step("SONG", "Pop Hits"), step("SONG", "Indie & Alternative"),
      step("SONG", "Pop Hits"), step("AD", None, "RANDOM"), step("SONG", "Classics"), step("SONG", "Pop Hits"),
      step("JINGLE", None, "RANDOM"), step("SONG", "Indie & Alternative"), step("SONG", "Pop Hits")]),
    ("Morning Show", [{"weekdays": WEEKDAYS, "startTime": "06:00", "endTime": "09:00"}],
     [step("JINGLE", None, "RANDOM"), step("SONG", "Morning Show"), step("VOICE_TRACK", None, "RANDOM"),
      step("SONG", "Morning Show"), step("SONG", "Pop Hits"), step("AD", None, "RANDOM"), step("SONG", "Morning Show")]),
    ("Night chill", [{"weekdays": ALLDAYS, "startTime": "22:00", "endTime": "06:00"}],
     [step("SONG", "Chill", "WEIGHTED_RECENCY"), step("SONG", "Chill", "WEIGHTED_RECENCY"),
      step("SONG", "Classics", "WEIGHTED_RECENCY"), step("JINGLE", None, "RANDOM")]),
]
for name, slots, steps in wheel_defs:
    if name not in wheels:
        call("POST", "/clock-wheels", {"name": name, "isActive": True, "slots": slots, "steps": steps})
default = wheels.get("Default")
if default and not default["steps"]:
    call("PATCH", "/clock-wheels/default", {"name": "Default", "isActive": True, "slots": [],
         "steps": [step("SONG", None, "LEAST_RECENTLY_PLAYED"), step("SONG", None), step("JINGLE", None, "RANDOM")]})

# --- Schedule rules ---------------------------------------------------------------------------
rules = {r["name"] for r in call("GET", "/schedule")}
rule_defs = [
    {"name": "Hourly station ID", "triggerType": "INTERVAL", "insertionMode": "ASAP", "intervalMinutes": 60,
     "weekdays": ALLDAYS, "windowStart": "06:00", "windowEnd": "23:00",
     "items": [{"mediaKind": "JINGLE", "mediaId": jingles["Radio Aurora Station ID"]}]},
    {"name": "Friday Classics Hour", "triggerType": "WEEKLY", "insertionMode": "AT_TIME", "weekdays": [5],
     "timeOfDay": "18:00",
     "items": [{"mediaKind": "JINGLE", "mediaId": jingles["Promo - Weekend Vibes"]}]
     + [{"mediaKind": "SONG", "mediaId": sid} for sid in []]},
    {"name": "Sweeper every 4 songs", "triggerType": "PLAY_COUNT", "insertionMode": "ASAP", "everyNPlays": 4,
     "items": [{"mediaKind": "JINGLE", "mediaId": jingles["Sweeper - More Music"]}]},
]
songs_resp = call("GET", "/library/songs?limit=200")
song_items = songs_resp.get("items", songs_resp) if isinstance(songs_resp, dict) else songs_resp
by_title = {s["title"]: s["id"] for s in song_items}
rule_defs[1]["items"] += [{"mediaKind": "SONG", "mediaId": by_title[t]} for t in
                          ["Paper Moon Waltz", "Old Records", "Silver Lining", "Rainy Tuesday"] if t in by_title]
for r in rule_defs:
    if r["name"] not in rules:
        call("POST", "/schedule", {**r, "isActive": True})

# --- External stream (relay), never started during the screenshots ----------------------------
relays = {r["name"] for r in call("GET", "/external-streams")}
if "Aurora Live: City Jazz Festival" not in relays:
    start = (now + timedelta(days=9)).replace(hour=18, minute=0, second=0)
    call("POST", "/external-streams", {
        "name": "Aurora Live: City Jazz Festival", "url": "https://example.com/jazzfest/live.mp3",
        "triggerType": "ONE_TIME", "insertionMode": "AT_TIME", "runAt": iso(start),
        "endBehavior": "AFTER_DURATION", "durationMs": 2 * 60 * 60 * 1000, "isActive": True})

# --- Scratch pad ------------------------------------------------------------------------------
slots = [{"position": i, "jingleId": None} for i in range(10)]
for i, t in enumerate(["Radio Aurora Station ID", "Sweeper - More Music", "Top of the Hour"]):
    slots[i]["jingleId"] = jingles[t]
call("PUT", "/settings/scratch-pad", {"slots": slots})

# --- Users ------------------------------------------------------------------------------------
from_templates = {
    "eva.presenter": ("Eva Novak", ["queue.manage", "playout.control", "scratchpad.play", "live.broadcast",
                                    "library.voicetracks.upload", "library.voicetracks.edit"]),
    "tom.editor": ("Tom Fischer", ["library.music.upload", "library.music.edit", "library.jingles.upload",
                                   "library.jingles.edit", "library.categories.manage"]),
}
users = {u["username"] for u in call("GET", "/users")}
alphabet = string.ascii_letters + string.digits
for username, (display, perms) in from_templates.items():
    if username not in users:
        call("POST", "/users", {"username": username, "displayName": display, "role": "MANAGER",
                                "password": "".join(secrets.choice(alphabet) for _ in range(24)), "permissions": perms})

# --- Playout ----------------------------------------------------------------------------------
try:
    call("POST", "/queue/mode", {"mode": "LIVE"})
except SystemExit as e:
    print("mode:", e)
try:
    call("POST", "/queue/start", {})
except SystemExit as e:
    print("start:", e)
print("done")
