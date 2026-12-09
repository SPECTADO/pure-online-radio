import multer from "multer";

// Caddy (apps/webserver/Caddyfile) sits in front of this in every real deployment and sets no
// `request_body max_size`, so it imposes no body cap by default -- these multer limits are the
// effective ones. If a cap is ever added to the Caddyfile, keep it >= these.
const MAX_AUDIO_BYTES = 200 * 1024 * 1024; // 200MB -- generous for uncompressed WAV/FLAC uploads.
const MAX_IMAGE_BYTES = 10 * 1024 * 1024; // 10MB -- cover art only.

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
  limits: { fileSize: MAX_AUDIO_BYTES },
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
  limits: { fileSize: Math.max(MAX_AUDIO_BYTES, MAX_IMAGE_BYTES), ...flatMetadataLimits },
}).fields([
  { name: "file", maxCount: 1 },
  { name: "coverArt", maxCount: 1 },
]);

/** Single optional image file under field name "logo" -- station branding. */
export const stationLogoUpload = multer({
  storage,
  fileFilter,
  limits: { fileSize: MAX_IMAGE_BYTES },
}).single("logo");
