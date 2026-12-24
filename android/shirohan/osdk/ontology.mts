// Shirohan (itonami-shirohan-android), AWAI-4687.
//
// Turns one picture into screen-printing films on the device. The plate engine is cloud-itonami/app-itonami-shirohan,
// pinned by the build script here; this describes the Android app around it: the job, its films, and saved files.
import { appOntology } from "../../desktop/pc-ab-device/osdk/app-ontology-kit.mts";

const PAGE = "android/shirohan/web/app.js";
const ACTIVITY = "android/shirohan/src/network/itonami/shirohan/ShirohanActivity.java";

export const app = appOntology({
  name: "itonami-shirohan-android", directory: "android/shirohan", packageId: "network.itonami.shirohan",
  manifest: { file: "android/shirohan/AndroidManifest.xml" }, owner: "cloud-itonami/app-itonami-shirohan",
});

const job = app.object("ShirohanPlateJob", "Plate job",
  "One run of the plate engine over one picture. Kept in memory only; a new run replaces it.", {
    jobId: "string",
    /** svg | image */
    inputKind: "string",
    /** 20 to 600 */
    printWidthMm: "double",
    /** 0 to 1: how far the white plate is drawn in under the colours */
    chokeMm: "double",
    separateColors: "boolean",
    preview: "string",
    underbase: "string",
  });
const film = app.object("ShirohanFilm", "Film", "One plate of a job as an SVG file; the white plate's name ends in -white.svg.",
  { fileName: "string", jobId: "string", svg: "string" });
const finding = app.object("ShirohanFinding", "Finding", "A remark of the plate engine about the picture.",
  { findingId: "string", jobId: "string", kind: "string", note: "string" }, "note");
const saved = app.object("ShirohanSavedFilm", "Saved film", "A film written to Download/Shirohan through MediaStore.",
  { fileName: "string", bytes: "long" });

app.link("plate-job-films", job, "films", film, "job", "jobId");
app.link("plate-job-findings", job, "findings", finding, "job", "jobId");

app.action("create", job, {
  name: "generate-plates", approval: "user-gesture", source: `${PAGE}#generate`,
  description: "Plan the films for the chosen picture, or for the built-in sample when none is chosen, in a worker. A picture over 8 MB is refused and an earlier run is stopped.",
});
app.action("create", saved, {
  name: "save-film", approval: "user-gesture", source: `${ACTIVITY}#saveSvg`,
  description: "Write one film to Download/Shirohan. The page calls it only for a trusted click; the file name and size are checked again in native code.",
});
app.read({
  name: "plan-svg", returns: "ShirohanPlateJob", approval: "none", source: "android/shirohan/cljs/bridge.cljs#planSvg",
  description: "Plate engine for an SVG picture.",
});
app.read({
  name: "plan-image", returns: "ShirohanPlateJob", approval: "none", source: "android/shirohan/cljs/bridge.cljs#planImage",
  description: "Plate engine for a bitmap: a 192 px copy for the colours and a 768 px copy for the outline.",
});
app.read({
  name: "preview-plate", returns: "ShirohanFilm", approval: "user-gesture", source: `${PAGE}#renderPreview`,
  description: "Show the print, the white plate or the underbase check.",
});
app.handoff({
  name: "choose-picture", opens: "Android document picker", approval: "android-confirmation", source: `${ACTIVITY}#onShowFileChooser`,
  description: "Let the user pick one picture; the app sees only that file.",
});

app.fact("The app declares no external operation.", "android/shirohan/web/descriptor.json", '"operations": []');
app.fact("The job lives in memory only.", "android/shirohan/web/descriptor.json", '"adapter": "memory"');
app.fact("A picture over 8 MB is refused.", PAGE, "file?.size > 8 * 1024 * 1024");
app.refersTo("The plate engine and its rules", "cloud-itonami/app-itonami-shirohan");
