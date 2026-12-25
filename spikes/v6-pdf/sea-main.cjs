const sea = require("node:sea"), fs = require("node:fs"), os = require("node:os"), path = require("node:path");
const { mergeInWorker } = require("./pdf-merge.cjs");
const file = path.join(fs.mkdtempSync(path.join(os.tmpdir(), "sea-")), "pdf.cjs");
fs.writeFileSync(file, Buffer.from(sea.getAsset("pdf")));
mergeInWorker([fs.readFileSync("2.pdf"), fs.readFileSync("3.pdf")], { toolkit: file }).then(
  (r) => { console.log("SEA", sea.isSea(), "merged", r.bytes.length, "bytes", r.bytes.subarray(0, 8).toString()); process.exit(0); },
  (e) => { console.log("SEA failed", e.code, e.message); process.exit(1); });
