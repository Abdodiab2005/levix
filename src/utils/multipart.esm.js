// Bounded multipart reader for panel uploads. Existing single-file callers
// keep their original cap and return shape.
//
// Node ships undici's Request/FormData/File, so there is no parser dependency
// to install. undici buffers file parts in memory, so the cap has to bite
// before that buffering finishes: a declared Content-Length is refused up
// front, and a chunked body (the Android bridge streams one, with no length)
// is counted as it arrives and cut off at the same cap.

const MAX_TOTAL_BYTES = 26 * 1024 * 1024; // a 20 MB file + fields + MIME overhead

export class MultipartError extends Error {}

/**
 * Parse a multipart request body.
 *
 * @param {import("express").Request} req
 * @param {{ maxFileSize?: number, maxTotalSize?: number, fileField?: string, maxFiles?: number }} [options]
 * @returns {Promise<{ fields: Record<string, string>, file: File | null, files?: File[] } | null>}
 *   null when the request is not multipart — the JSON parser owns those.
 */
export async function readMultipartForm(req, options = {}) {
  const contentType = String(req.headers["content-type"] || "");
  if (!contentType.toLowerCase().startsWith("multipart/form-data")) return null;

  const declared = Number(req.headers["content-length"] || 0);
  const cap = options.maxTotalSize ?? MAX_TOTAL_BYTES;
  if (declared > cap) {
    throw new MultipartError("Attachment is too large");
  }

  let tooLarge = false;
  async function* capped() {
    let received = 0;
    for await (const chunk of req) {
      received += chunk.length;
      if (received > cap) {
        tooLarge = true;
        throw new MultipartError("Attachment is too large");
      }
      yield chunk;
    }
  }

  const request = new Request("http://localhost/", {
    method: "POST",
    headers: { "content-type": contentType },
    body: capped(),
    duplex: "half",
  });
  let form;
  try {
    form = await request.formData();
  } catch {
    if (tooLarge) throw new MultipartError("Attachment is too large");
    // A body that is not really multipart (the browser builds these, so this
    // is a broken client, not an operator error) is refused, not crashed on.
    throw new MultipartError("Could not read the upload");
  }

  const files = [];
  const fields = {};
  let file = null;
  const maxFileSize = options.maxFileSize ?? 0;
  for (const [key, value] of form.entries()) {
    if (options.fileField) {
      if (key !== options.fileField || typeof value === "string")
        throw new MultipartError("Invalid file field");
      if (files.length >= options.maxFiles) throw new MultipartError("Too many files");
      files.push(value);
    }
    if (typeof value === "string") {
      fields[key] = value;
      continue;
    }
    if (maxFileSize && value.size > maxFileSize) {
      throw new MultipartError("Attachment is too large");
    }
    // The panel forms carry exactly one file each; a later one replaces it.
    file = value;
  }
  return options.fileField ? { fields, file, files } : { fields, file };
}

/** Read the parsed file part into a Buffer for forwarding. */
export async function fileToBuffer(file) {
  if (!file) return null;
  return Buffer.from(await file.arrayBuffer());
}
