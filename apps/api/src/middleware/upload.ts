import multer from "multer";

// Caddy (apps/webserver/Caddyfile) sits in front of this in every real deployment and sets no
// `request_body max_size`, so it imposes no body cap by default -- these multer limits are the
// effective ones. If a cap is ever added to the Caddyfile, keep it >= these.
const MAX_AUDIO_BYTES = 200 * 1024 * 1024; // 200MB -- generous for uncompressed WAV/FLAC uploads.
const MAX_IMAGE_BYTES = 10 * 1024 * 1024; // 10MB -- cover art only.
const MAX_LOGO_BYTES = 5 * 1024 * 1024; // 5MB -- a station logo; kept below 8 MB (SonarCloud S5693).

// Busboy's defaults leave the number of text fields and parts unbounded (each field up to 1 MB),
// and memoryStorage keeps every field in req.body, so without these one request could buffer an
// unbounded amount of text regardless of `fileSize`. The panel sends at most ~15 fields (arrays go
// as one JSON string); 100 leaves room for API clients that repeat a field name per value.
// `fieldSize` stays at busboy's 1 MB default on purpose: the panel resends stored text (e.g. the
// station description) on every save, so a lower cap would lock out data that was accepted before.
const FIELD_LIMITS = { fields: 100, parts: 102 };

function fileFilter(
  _req: unknown,
  file: Express.Multer.File,
  cb: (error: Error | null, acceptFile?: boolean) => void,
) {
  if (file.fieldname === "coverArt" || file.fieldname === "logo") {
    cb(file.mimetype.startsWith("image/") ? null : new Error(`${file.fieldname} must be an image file`), true);
    return;
  }
  cb(file.mimetype.startsWith("audio/") ? null : new Error("file must be an audio file"), true);
}

/** In-memory storage: files are small enough (relative to container memory)
 * that streaming straight to a Buffer, then to the object store in one PutObject call,
 * is simpler than juggling a temp-file + multipart S3 upload for v1. */
const storage = multer.memoryStorage();

const audioOptions = {
  storage,
  fileFilter,
  limits: { fileSize: MAX_AUDIO_BYTES, files: 1, ...FIELD_LIMITS },
};

/** Single audio file under field name "file" -- ads and voice tracks. */
export const audioUpload = multer(audioOptions).single("file");

// These routes accept flat metadata fields, including repeated names and JSON strings.
// Reject bracket paths before Multer can turn a text field into a sparse array.
const flatMetadataLimits = { fieldNestingDepth: 0 };

export const jingleUpload = multer({
  ...audioOptions,
  limits: { ...audioOptions.limits, ...flatMetadataLimits },
}).single("file");

/** Audio file ("file") plus an optional cover art image ("coverArt") -- songs. */
export const songUpload = multer({
  storage,
  fileFilter,
  limits: { fileSize: Math.max(MAX_AUDIO_BYTES, MAX_IMAGE_BYTES), files: 2, ...FIELD_LIMITS, ...flatMetadataLimits },
}).fields([
  { name: "file", maxCount: 1 },
  { name: "coverArt", maxCount: 1 },
]);

/** Single optional image file under field name "logo" -- station branding. */
export const stationLogoUpload = multer({
  storage,
  fileFilter,
  limits: { fileSize: MAX_LOGO_BYTES, files: 1, ...FIELD_LIMITS },
}).single("logo");
