import { useEffect, useMemo, useRef, useState, type MouseEvent } from "react";
import { compareToReference, type CompareResult } from "./pipeline/compare";
import { inspectSet } from "./pipeline/inspect";
import { clockLight, type SphereMark } from "./pipeline/lights";
import { trackDefects, type TrackedDefect } from "./pipeline/track";
import {
  DEFAULT_TOLERANCES,
  type InspectionResult,
  type RgbImage,
  type ScaleCalibration,
  type Tolerances,
  type Vec3,
} from "./pipeline/types";
import { decodeToLinear } from "./ui/decode";
import { paintMap, type MapMode } from "./ui/paint";
import { buildReportHtml, downloadText } from "./ui/report";

type Page = "bench" | "capture" | "upload" | "inspect" | "compare" | "track" | "method";

interface Frame {
  id: string;
  image: RgbImage;
  preview: string;
  hour: number;
}

interface SampleManifest {
  id: string;
  title: string;
  kind: string;
  license: string;
  files: string[];
  lights: Vec3[];
  sphere?: SphereMark;
}

const HOURS = [12, 1.5, 3, 4.5, 6, 7.5, 9, 10.5];
const SAMPLE_IDS = [
  "anodized-plate",
  "golden-housing",
  "candidate-housing",
  "before-repair",
  "after-wear",
  "sphere-plate",
  "glossy-plate",
];

export default function App() {
  const [page, setPage] = useState<Page>("bench");
  const [partName, setPartName] = useState("Untitled part");
  const [frames, setFrames] = useState<Frame[]>([]);
  const [result, setResult] = useState<InspectionResult | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [tolerances, setTolerances] = useState<Tolerances>(DEFAULT_TOLERANCES);
  const [scale, setScale] = useState<ScaleCalibration | null>(null);
  const [sphere, setSphere] = useState<SphereMark | null>(null);
  const [flip, setFlip] = useState(false);
  const [samples, setSamples] = useState<SampleManifest[]>([]);
  const [history, setHistory] = useState<{ name: string; grade: string; count: number; at: string }[]>([]);
  const [reference, setReference] = useState<InspectionResult | null>(null);
  const [earlier, setEarlier] = useState<InspectionResult | null>(null);

  useEffect(() => {
    Promise.all(
      SAMPLE_IDS.map(async (id) => {
        const res = await fetch(`/samples/${id}/manifest.json`);
        if (!res.ok) throw new Error(`Sample ${id} is missing.`);
        return (await res.json()) as SampleManifest;
      }),
    )
      .then(setSamples)
      .catch((err: unknown) => setError(err instanceof Error ? err.message : "Could not load samples."));
    const saved = localStorage.getItem("rakegauge-history");
    if (saved) setHistory(JSON.parse(saved) as typeof history);
  }, []);

  async function runInspection(nextFrames = frames, nextSphere = sphere, nextFlip = flip, nextName = partName) {
    setBusy("Reconstructing normals, height, and defects.");
    setError(null);
    try {
      await wait(20);
      const lights = nextSphere ? undefined : nextFrames.map((f) => clockLight(f.hour, 50));
      const inspected = inspectSet(
        nextFrames.map((f) => f.image),
        {
          lights,
          sphere: nextSphere,
          flipRelief: nextFlip,
          tolerances,
          scale,
          maxSide: 280,
        },
      );
      setResult(inspected);
      setPage("inspect");
      const entry = {
        name: nextName,
        grade: inspected.grade,
        count: inspected.defects.filter((d) => d.kind !== "texture").length,
        at: new Date().toLocaleString(),
      };
      const nextHistory = [entry, ...history].slice(0, 12);
      setHistory(nextHistory);
      localStorage.setItem("rakegauge-history", JSON.stringify(nextHistory));
    } catch (err) {
      setError(err instanceof Error ? err.message : "Inspection failed.");
    } finally {
      setBusy(null);
    }
  }

  async function loadSample(id: string) {
    setBusy(`Loading ${id}.`);
    setError(null);
    try {
      const manifest = samples.find((s) => s.id === id) ?? ((await fetch(`/samples/${id}/manifest.json`).then((r) => r.json())) as SampleManifest);
      const loaded: Frame[] = [];
      for (let i = 0; i < manifest.files.length; i++) {
        const image = await decodeToLinear(`/samples/${id}/${manifest.files[i]}`);
        loaded.push({
          id: `${id}-${i}`,
          image,
          preview: previewFromLinear(image),
          hour: HOURS[i] ?? 12,
        });
      }
      setFrames(loaded);
      setPartName(manifest.title);
      setSphere(manifest.sphere ?? null);
      setFlip(false);
      await runInspection(loaded, manifest.sphere ?? null, false, manifest.title);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Could not open the sample.");
      setBusy(null);
    }
  }

  return (
    <div className="app">
      <header className="top">
        <div className="brand">
          RakeGauge <span>surface inspection</span>
        </div>
        <div className="top-meta">{result ? `${partName} · ${result.grade}` : "no inspection loaded"}</div>
      </header>
      <div className="layout">
        <nav className="nav" aria-label="Instrument sections">
          {(
            [
              ["bench", "Bench"],
              ["capture", "Capture"],
              ["upload", "Upload"],
              ["inspect", "Inspection"],
              ["compare", "Reference"],
              ["track", "Before / after"],
              ["method", "Method"],
            ] as [Page, string][]
          ).map(([id, label]) => (
            <button key={id} aria-current={page === id ? "page" : undefined} onClick={() => setPage(id)}>
              {label}
            </button>
          ))}
        </nav>
        <main className="main">
          {error && <div className="error" role="alert">{error}</div>}
          {busy && <div className="loading" role="status">{busy}</div>}
          {page === "bench" && (
            <Bench
              samples={samples}
              history={history}
              onSample={loadSample}
              onCapture={() => setPage("capture")}
              onUpload={() => setPage("upload")}
            />
          )}
          {page === "capture" && (
            <Capture
              frames={frames}
              setFrames={setFrames}
              onReady={() => runInspection()}
            />
          )}
          {page === "upload" && (
            <Upload
              frames={frames}
              setFrames={setFrames}
              sphere={sphere}
              setSphere={setSphere}
              onReady={() => runInspection()}
            />
          )}
          {page === "inspect" && (
            <InspectView
              partName={partName}
              setPartName={setPartName}
              result={result}
              tolerances={tolerances}
              setTolerances={setTolerances}
              scale={scale}
              setScale={setScale}
              flip={flip}
              onFlip={() => {
                const next = !flip;
                setFlip(next);
                void runInspection(frames, sphere, next);
              }}
              onRerun={() => runInspection()}
              onKeepReference={() => result && setReference(result)}
              onKeepEarlier={() => result && setEarlier(result)}
            />
          )}
          {page === "compare" && <CompareView current={result} reference={reference} />}
          {page === "track" && <TrackView current={result} earlier={earlier} />}
          {page === "method" && <Method />}
        </main>
      </div>
    </div>
  );
}

function Bench(props: {
  samples: SampleManifest[];
  history: { name: string; grade: string; count: number; at: string }[];
  onSample: (id: string) => void;
  onCapture: () => void;
  onUpload: () => void;
}) {
  return (
    <div className="stack">
      <div>
        <h1>Inspect a surface from raking light</h1>
        <p className="lede">
          Brace the camera. Move a separate lamp around the part and take one photo per direction.
          RakeGauge aligns the frames, recovers normals, albedo, height, and curvature, then measures
          scratches, pits, and dents against your tolerances.
        </p>
      </div>
      <div className="row">
        <button className="btn" onClick={props.onCapture}>Start guided capture</button>
        <button className="btn secondary" onClick={props.onUpload}>Upload an image set</button>
      </div>
      <hr className="rule" />
      <h2>Built-in sample sets</h2>
      <p className="muted">Each set is a physically rendered synthetic capture, labeled as such. Opening one runs the same pipeline used for phone photos.</p>
      {props.samples.length === 0 ? (
        <div className="empty">Sample sets are loading.</div>
      ) : (
        <div className="sample-list">
          {props.samples.map((sample) => (
            <button key={sample.id} onClick={() => props.onSample(sample.id)}>
              <span>
                {sample.title}
                <br />
                <small>{sample.license}</small>
              </span>
              <span className="mono">open</span>
            </button>
          ))}
        </div>
      )}
      <hr className="rule" />
      <h2>Recent inspections</h2>
      {props.history.length === 0 ? (
        <div className="empty">No inspection has been saved on this device yet.</div>
      ) : (
        <table>
          <thead><tr><th>Part</th><th>Grade</th><th>Defects</th><th>When</th></tr></thead>
          <tbody>
            {props.history.map((row) => (
              <tr key={row.at + row.name}>
                <td>{row.name}</td>
                <td className={`grade-${row.grade}`}>{row.grade}</td>
                <td className="mono">{row.count}</td>
                <td className="mono">{row.at}</td>
              </tr>
            ))}
          </tbody>
        </table>
      )}
    </div>
  );
}

function Capture(props: { frames: Frame[]; setFrames: (frames: Frame[]) => void; onReady: () => void }) {
  const videoRef = useRef<HTMLVideoElement>(null);
  const [live, setLive] = useState(false);
  const [message, setMessage] = useState("Camera is off. Prop the phone so it cannot move.");
  const hour = HOURS[props.frames.length] ?? 12;

  async function start() {
    try {
      const stream = await navigator.mediaDevices.getUserMedia({
        video: { facingMode: { ideal: "environment" }, width: { ideal: 1280 } },
        audio: false,
      });
      if (videoRef.current) {
        videoRef.current.srcObject = stream;
        await videoRef.current.play();
      }
      setLive(true);
      setMessage("Camera is live. Keep it still. Move only the lamp.");
    } catch {
      setMessage("The camera could not be opened. Use upload if this browser blocks camera access.");
    }
  }

  async function shoot() {
    const video = videoRef.current;
    if (!video || !video.videoWidth) return;
    const canvas = document.createElement("canvas");
    canvas.width = video.videoWidth;
    canvas.height = video.videoHeight;
    const ctx = canvas.getContext("2d");
    if (!ctx) return;
    ctx.drawImage(video, 0, 0);
    const blob = await new Promise<Blob | null>((resolve) => canvas.toBlob(resolve, "image/jpeg", 0.92));
    if (!blob) return;
    const image = await decodeToLinear(blob);
    props.setFrames([
      ...props.frames,
      { id: `cap-${Date.now()}`, image, preview: canvas.toDataURL("image/jpeg", 0.7), hour },
    ]);
  }

  return (
    <div className="stack">
      <h1>Guided capture</h1>
      <p className="lede">
        Classic photometric stereo needs a fixed camera and a moving light. Do not walk around the part
        with the phone torch, because that moves the camera. Hold a second lamp at about 50 degrees and
        place it at the marked clock position.
      </p>
      <div className="results">
        <div>
          <div className="viewport">
            <video ref={videoRef} playsInline muted />
            {props.frames[0] && (
              <div className="ghost">
                <img src={props.frames[0].preview} alt="First frame, used as an alignment guide" />
              </div>
            )}
          </div>
          <div className="capture-bar">
            {!live && <button className="btn" onClick={start}>Open camera</button>}
            <button className="btn" onClick={shoot} disabled={!live || props.frames.length >= 8}>Capture {clockLabel(hour)}</button>
            <button className="btn secondary" onClick={() => props.setFrames(props.frames.slice(0, -1))} disabled={!props.frames.length}>Retake last</button>
          </div>
          <p className="muted">{message}</p>
        </div>
        <div>
          <h2>Lamp position</h2>
          <Clock hour={hour} done={props.frames.length} />
          <p className="mono">{props.frames.length} of 8 frames</p>
          <p className="muted">The faint overlay is the first frame. If the part drifts, stop and start again.</p>
          <button className="btn" disabled={props.frames.length < 4} onClick={props.onReady}>Reconstruct</button>
        </div>
      </div>
    </div>
  );
}

function Upload(props: {
  frames: Frame[];
  setFrames: (frames: Frame[]) => void;
  sphere: SphereMark | null;
  setSphere: (sphere: SphereMark | null) => void;
  onReady: () => void;
}) {
  const [marking, setMarking] = useState(false);

  async function onFiles(files: FileList | null) {
    if (!files) return;
    const next: Frame[] = [];
    for (let i = 0; i < files.length; i++) {
      const image = await decodeToLinear(files[i]);
      next.push({
        id: `${files[i].name}-${i}`,
        image,
        preview: previewFromLinear(image),
        hour: HOURS[i] ?? 12,
      });
    }
    props.setFrames(next);
  }

  function markSphere(event: MouseEvent<HTMLImageElement>) {
    if (!marking || !props.frames[0]) return;
    const rect = event.currentTarget.getBoundingClientRect();
    const x = ((event.clientX - rect.left) / rect.width) * props.frames[0].image.width;
    const y = ((event.clientY - rect.top) / rect.height) * props.frames[0].image.height;
    if (!props.sphere) {
      props.setSphere({ cx: x, cy: y, radius: Math.min(props.frames[0].image.width, props.frames[0].image.height) * 0.08, kind: "matte" });
    } else {
      const radius = Math.hypot(x - props.sphere.cx, y - props.sphere.cy);
      props.setSphere({ ...props.sphere, radius: Math.max(6, radius) });
      setMarking(false);
    }
  }

  return (
    <div className="stack">
      <h1>Upload an image set</h1>
      <p className="lede">Add at least four photos of the same view, each lit from a different direction. Assign the clock position of the lamp for each frame.</p>
      <input type="file" accept="image/*" multiple onChange={(e) => void onFiles(e.target.files)} />
      {props.frames.length === 0 ? (
        <div className="empty">No frames loaded.</div>
      ) : (
        <table>
          <thead><tr><th>Frame</th><th>Lamp</th><th>Size</th></tr></thead>
          <tbody>
            {props.frames.map((frame, index) => (
              <tr key={frame.id}>
                <td><img src={frame.preview} alt="" width={72} /></td>
                <td>
                  <select
                    value={frame.hour}
                    onChange={(e) => {
                      const hour = Number(e.target.value);
                      props.setFrames(props.frames.map((f, i) => (i === index ? { ...f, hour } : f)));
                    }}
                  >
                    {HOURS.map((h) => <option key={h} value={h}>{clockLabel(h)}</option>)}
                  </select>
                </td>
                <td className="mono">{frame.image.width}×{frame.image.height}</td>
              </tr>
            ))}
          </tbody>
        </table>
      )}
      {props.frames[0] && (
        <div>
          <h2>Optional reference sphere</h2>
          <p className="muted">Click the sphere center, then click its edge. A matte white ball is preferred. A shiny ball uses the highlight.</p>
          <div className="row">
            <button className="btn secondary" onClick={() => setMarking(true)}>{marking ? "Click the image" : "Mark sphere"}</button>
            <button className="btn secondary" onClick={() => props.sphere && props.setSphere({ ...props.sphere, kind: props.sphere.kind === "matte" ? "shiny" : "matte" })}>
              {props.sphere?.kind === "shiny" ? "Shiny sphere" : "Matte sphere"}
            </button>
            <button className="btn secondary" onClick={() => props.setSphere(null)}>Clear sphere</button>
          </div>
          <img src={props.frames[0].preview} alt="First frame" onClick={markSphere} style={{ maxWidth: 360, marginTop: 8, cursor: marking ? "crosshair" : "default" }} />
          {props.sphere && <p className="mono">Sphere {props.sphere.cx.toFixed(0)}, {props.sphere.cy.toFixed(0)}, r {props.sphere.radius.toFixed(0)}</p>}
        </div>
      )}
      <button className="btn" disabled={props.frames.length < 4} onClick={props.onReady}>Reconstruct</button>
    </div>
  );
}

function InspectView(props: {
  partName: string;
  setPartName: (name: string) => void;
  result: InspectionResult | null;
  tolerances: Tolerances;
  setTolerances: (t: Tolerances) => void;
  scale: ScaleCalibration | null;
  setScale: (s: ScaleCalibration | null) => void;
  flip: boolean;
  onFlip: () => void;
  onRerun: () => void;
  onKeepReference: () => void;
  onKeepEarlier: () => void;
}) {
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const [mode, setMode] = useState<MapMode>("defects");
  const [selected, setSelected] = useState<string | null>(null);
  const [light, setLight] = useState<[number, number, number]>([0.4, -0.3, 0.86]);
  const [scaleMm, setScaleMm] = useState("10");
  const [scalePx, setScalePx] = useState("100");

  const result = props.result;
  useEffect(() => {
    if (!result) return;
    const first = result.defects.find((d) => d.kind !== "texture") ?? result.defects[0];
    setSelected(first?.id ?? null);
  }, [result]);
  useEffect(() => {
    if (!result || !canvasRef.current) return;
    paintMap(canvasRef.current, result.maps, mode, result.defects, light, selected);
  }, [result, mode, light, selected]);

  const profile = useMemo(() => {
    if (!result || !selected) return [];
    const defect = result.defects.find((d) => d.id === selected);
    if (!defect) return [];
    const y = Math.max(0, Math.min(result.maps.height - 1, Math.round(defect.cy)));
    const values: number[] = [];
    for (let x = 0; x < result.maps.width; x++) values.push(result.maps.residual[y * result.maps.width + x]);
    return values;
  }, [result, selected]);

  if (!result) {
    return <div className="empty">No inspection yet. Open a sample, capture a set, or upload photos.</div>;
  }

  function exportReport() {
    const canvas = canvasRef.current;
    if (!canvas || !result) return;
    const html = buildReportHtml({
      partName: props.partName,
      result,
      tolerances: props.tolerances,
      scale: props.scale,
      mapPng: canvas.toDataURL("image/png"),
    });
    downloadText(`${props.partName.replace(/\s+/g, "-")}-report.html`, html, "text/html");
  }

  return (
    <div className="stack">
      <div className="row" style={{ justifyContent: "space-between" }}>
        <div>
          <h1>{props.partName}</h1>
          <p className={`grade-${result.grade}`}>Grade {result.grade}. {result.defects.filter((d) => d.kind !== "texture").length} shape defects.</p>
        </div>
        <div className="field">
          <label htmlFor="part">Part name</label>
          <input id="part" value={props.partName} onChange={(e) => props.setPartName(e.target.value)} />
        </div>
      </div>
      <div className="results">
        <div>
          <div className="maps" role="tablist">
            {(["photo", "albedo", "normals", "height", "curvature", "residual", "defects", "relight"] as MapMode[]).map((item) => (
              <button key={item} aria-pressed={mode === item} onClick={() => setMode(item)}>{item}</button>
            ))}
          </div>
          <div className="viewport">
            <canvas
              ref={canvasRef}
              onPointerMove={(e) => {
                if (mode !== "relight") return;
                const rect = e.currentTarget.getBoundingClientRect();
                const x = ((e.clientX - rect.left) / rect.width) * 2 - 1;
                const y = ((e.clientY - rect.top) / rect.height) * 2 - 1;
                const z = Math.sqrt(Math.max(0.05, 1 - Math.min(0.95, x * x + y * y)));
                const n = Math.hypot(x, y, z);
                setLight([x / n, y / n, z / n]);
              }}
            />
          </div>
          {mode === "relight" && <p className="muted">Drag across the map to move the inspection light.</p>}
          <h2>Cross-section</h2>
          <Profile values={profile} />
          <p className="muted">Residual height along the selected defect row. Depth is {props.scale ? "scaled" : "relative"}.</p>
        </div>
        <div className="stack">
          <div>
            <h2>Defects</h2>
            {result.defects.length === 0 ? (
              <div className="empty">No defect passed the detection threshold.</div>
            ) : (
              <table>
                <thead><tr><th>ID</th><th>Kind</th><th>Size</th><th>Depth</th><th>Grade</th></tr></thead>
                <tbody>
                  {result.defects.map((d) => (
                    <tr key={d.id} className={selected === d.id ? "selected" : ""} onClick={() => setSelected(d.id)}>
                      <td className="mono">{d.id}</td>
                      <td>{d.kind}</td>
                      <td className="mono">{d.lengthMm != null ? `${d.lengthMm.toFixed(2)} mm` : `${d.lengthPx.toFixed(1)} px`}</td>
                      <td className="mono">{d.depthMm != null ? d.depthMm.toFixed(3) : d.depthRel.toFixed(2)}</td>
                      <td className={`grade-${d.grade}`}>{d.grade}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            )}
          </div>
          <div>
            <h2>Roughness</h2>
            <p className="mono">Sa {result.roughness.sa.toFixed(3)} · Sq {result.roughness.sq.toFixed(3)} · {result.roughness.unit}</p>
          </div>
          <div>
            <h2>Capture notes</h2>
            {result.warnings.map((w) => <p key={w.code + w.message} className={`notice ${w.level}`}>{w.message}</p>)}
          </div>
          <div>
            <h2>Scale</h2>
            <p className="muted">Without a known length, measurements stay in pixels and relative depth.</p>
            <div className="row">
              <div className="field"><label>Known length, mm</label><input value={scaleMm} onChange={(e) => setScaleMm(e.target.value)} /></div>
              <div className="field"><label>Same length, px</label><input value={scalePx} onChange={(e) => setScalePx(e.target.value)} /></div>
            </div>
            <button className="btn secondary" onClick={() => {
              const mm = Number(scaleMm);
              const px = Number(scalePx);
              if (mm > 0 && px > 0) props.setScale({ mmPerPixel: mm / px, label: `${mm} mm over ${px} px` });
            }}>Apply scale</button>
            <button className="btn secondary" onClick={props.onRerun}>Regrade</button>
          </div>
          <div>
            <h2>Tolerances</h2>
            <ToleranceFields tolerances={props.tolerances} onChange={props.setTolerances} />
          </div>
          <div className="row">
            <button className="btn" onClick={exportReport}>Export report</button>
            <button className="btn secondary" onClick={props.onFlip}>{props.flip ? "Relief flipped" : "Flip relief"}</button>
            <button className="btn secondary" onClick={props.onKeepReference}>Use as reference</button>
            <button className="btn secondary" onClick={props.onKeepEarlier}>Keep as earlier</button>
          </div>
        </div>
      </div>
    </div>
  );
}

function CompareView({ current, reference }: { current: InspectionResult | null; reference: InspectionResult | null }) {
  const [compared, setCompared] = useState<CompareResult | null>(null);
  if (!current || !reference) {
    return <div className="empty">Open a reference inspection and keep it, then open the candidate and compare.</div>;
  }
  return (
    <div className="stack">
      <h1>Reference comparison</h1>
      <p className="lede">The candidate residual is aligned to the reference. Marks that exist on both parts are treated as shared, not as new damage.</p>
      <button className="btn" onClick={() => setCompared(compareToReference(reference.maps, current.maps, current.defects))}>Compare current part</button>
      {compared && (
        <>
          <p className="mono">Alignment {compared.dx.toFixed(1)}, {compared.dy.toFixed(1)} px · shared {compared.shared} · new {compared.newDefects.length}</p>
          <table>
            <thead><tr><th>ID</th><th>Kind</th><th>Length</th><th>Depth</th></tr></thead>
            <tbody>
              {compared.newDefects.map((d) => (
                <tr key={d.id}><td>{d.id}</td><td>{d.kind}</td><td className="mono">{d.lengthPx.toFixed(1)} px</td><td className="mono">{d.depthRel.toFixed(2)}</td></tr>
              ))}
            </tbody>
          </table>
          {compared.notes.map((note) => <p key={note} className="muted">{note}</p>)}
        </>
      )}
    </div>
  );
}

function TrackView({ current, earlier }: { current: InspectionResult | null; earlier: InspectionResult | null }) {
  const [rows, setRows] = useState<TrackedDefect[] | null>(null);
  if (!current || !earlier) {
    return <div className="empty">Keep an earlier inspection, then open the later one and track the defects.</div>;
  }
  return (
    <div className="stack">
      <h1>Before and after</h1>
      <p className="lede">Defects are matched by position. A match that grew in length, area, or depth is marked worsened.</p>
      <button className="btn" onClick={() => setRows(trackDefects(earlier.defects, current.defects))}>Track defects</button>
      {rows && (
        <table>
          <thead><tr><th>Status</th><th>Before</th><th>After</th><th>Note</th></tr></thead>
          <tbody>
            {rows.map((row, i) => (
              <tr key={i}>
                <td>{row.status}</td>
                <td className="mono">{row.before ? `${row.before.kind} ${row.before.lengthPx.toFixed(1)} px` : "—"}</td>
                <td className="mono">{row.after ? `${row.after.kind} ${row.after.lengthPx.toFixed(1)} px` : "—"}</td>
                <td>{row.note}</td>
              </tr>
            ))}
          </tbody>
        </table>
      )}
    </div>
  );
}

function Method() {
  return (
    <div className="stack">
      <h1>Method and limits</h1>
      <p className="lede">RakeGauge uses photometric stereo. The camera stays fixed. The light moves. Brightness under several directions gives a surface normal and an albedo at each pixel.</p>
      <p>Phone JPEGs are converted from sRGB to linear light before the solve. Dark shadow readings and clipped glare are dropped when enough other lights remain. Height is integrated from the normals. Depth is relative unless you enter a scale.</p>
      <p>Glossy paint, polished metal, glass, and mirrors break the matte-surface assumption. The capture notes report glare, blur, clipping, and camera shift.</p>
      <p>A matte or shiny sphere in the frame can estimate each light direction. Without a sphere, the clock position you assign is used. Those directions are approximate.</p>
      <p>Nearby industrial systems from Tomomi Research and Rongcheer use controlled lighting rigs. NACK3D uses phone capture to build game textures. This instrument is for inspection: measurement, tolerances, reference comparison, and a report.</p>
    </div>
  );
}

function Clock({ hour, done }: { hour: number; done: number }) {
  return (
    <div className="clock" aria-hidden="true">
      {HOURS.map((h, i) => {
        const a = ((h % 12) / 12) * Math.PI * 2 - Math.PI / 2;
        const x = 84 + Math.cos(a) * 68;
        const y = 84 + Math.sin(a) * 68;
        return <i key={h} className={i < done || h === hour ? "on" : ""} style={{ left: x, top: y }} />;
      })}
    </div>
  );
}

function Profile({ values }: { values: number[] }) {
  const ref = useRef<HTMLCanvasElement>(null);
  useEffect(() => {
    const canvas = ref.current;
    if (!canvas) return;
    const ctx = canvas.getContext("2d");
    if (!ctx) return;
    canvas.width = 480;
    canvas.height = 92;
    ctx.fillStyle = "#f3efe6";
    ctx.fillRect(0, 0, 480, 92);
    if (!values.length) return;
    const min = Math.min(...values);
    const max = Math.max(...values);
    ctx.strokeStyle = "#7a3e28";
    ctx.beginPath();
    values.forEach((v, i) => {
      const x = (i / (values.length - 1)) * 480;
      const y = 82 - ((v - min) / (max - min || 1)) * 70;
      if (i === 0) ctx.moveTo(x, y);
      else ctx.lineTo(x, y);
    });
    ctx.stroke();
  }, [values]);
  return <canvas ref={ref} className="profile" aria-label="Cross-section of residual height" />;
}

function ToleranceFields({ tolerances, onChange }: { tolerances: Tolerances; onChange: (t: Tolerances) => void }) {
  const fields: [keyof Tolerances, string][] = [
    ["maxScratchLengthMm", "Scratch length mm"],
    ["maxPitDiameterMm", "Pit diameter mm"],
    ["maxDentDepthMm", "Dent depth mm"],
    ["maxDefectCount", "Defect count"],
  ];
  return (
    <div className="row">
      {fields.map(([key, label]) => (
        <div className="field" key={key}>
          <label>{label}</label>
          <input
            value={tolerances[key]}
            onChange={(e) => onChange({ ...tolerances, [key]: Number(e.target.value) })}
          />
        </div>
      ))}
    </div>
  );
}

function clockLabel(hour: number): string {
  const h = Math.floor(hour);
  const m = hour % 1 ? "30" : "00";
  return `${h}:${m}`;
}

function previewFromLinear(img: RgbImage): string {
  const canvas = document.createElement("canvas");
  canvas.width = img.width;
  canvas.height = img.height;
  const ctx = canvas.getContext("2d");
  if (!ctx) return "";
  const out = ctx.createImageData(img.width, img.height);
  for (let i = 0; i < img.width * img.height; i++) {
    out.data[i * 4] = Math.round(Math.min(1, img.data[i * 3] ** (1 / 2.2)) * 255);
    out.data[i * 4 + 1] = Math.round(Math.min(1, img.data[i * 3 + 1] ** (1 / 2.2)) * 255);
    out.data[i * 4 + 2] = Math.round(Math.min(1, img.data[i * 3 + 2] ** (1 / 2.2)) * 255);
    out.data[i * 4 + 3] = 255;
  }
  ctx.putImageData(out, 0, 0);
  return canvas.toDataURL("image/jpeg", 0.8);
}

function wait(ms: number) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}
