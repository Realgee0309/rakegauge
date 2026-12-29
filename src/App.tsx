import { useEffect, useMemo, useRef, useState, type MouseEvent } from "react";
import { compareToReference, type CompareResult } from "./pipeline/compare";
import { inspectSet } from "./pipeline/inspect";
import { clockLight, type SphereMark } from "./pipeline/lights";
import type { NearLampSetup } from "./pipeline/near";
import { trackDefects, type TrackedDefect } from "./pipeline/track";
import {
  DEFAULT_TOLERANCES,
  type InspectionResult,
  type RgbImage,
  type ScaleCalibration,
  type Tolerances,
  type Vec3,
} from "./pipeline/types";
import { grayFromRgba, scoreFrame, type LiveQuality } from "./pipeline/live";
import { rgbToGray } from "./pipeline/image";
import { decodeToLinear } from "./ui/decode";
import { paintMap, type MapMode } from "./ui/paint";
import { buildReportPdf, canvasJpeg, downloadBlob } from "./ui/pdf";
import { buildReportHtml, downloadText } from "./ui/report";
import { deleteInspection, listInspections, loadInspection, saveInspection, type SavedInspection } from "./ui/store";

type Page = "bench" | "capture" | "upload" | "inspect" | "history" | "batch" | "compare" | "track" | "method";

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

interface BatchJob {
  id: string;
  name: string;
  frames: Frame[];
  sphere: SphereMark | null;
  status: "queued" | "done" | "failed";
  grade?: string;
  defects?: number;
  error?: string;
}

interface NativeBridge {
  requestCapture?: () => void;
  motion?: () => number;
  share?: (filename: string, base64: string, mime: string) => void;
  cameraLocked?: () => boolean;
  setGhost?: (base64: string) => void;
  clearGhost?: () => void;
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

function nativeBridge(): NativeBridge | null {
  return (window as unknown as { RakeGaugeNative?: NativeBridge }).RakeGaugeNative ?? null;
}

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
  const [nearLamp, setNearLamp] = useState<NearLampSetup | null>(null);
  const [samples, setSamples] = useState<SampleManifest[]>([]);
  const [history, setHistory] = useState<SavedInspection[]>([]);
  const [reference, setReference] = useState<InspectionResult | null>(null);
  const [earlier, setEarlier] = useState<InspectionResult | null>(null);
  const [batch, setBatch] = useState<BatchJob[]>([]);

  useEffect(() => {
    Promise.all(
      SAMPLE_IDS.map(async (id) => {
        const res = await fetch(`./samples/${id}/manifest.json`);
        if (!res.ok) throw new Error(`Sample ${id} is missing.`);
        return (await res.json()) as SampleManifest;
      }),
    )
      .then(setSamples)
      .catch((err: unknown) => setError(err instanceof Error ? err.message : "Could not load samples."));
    void refreshHistory();
  }, []);

  async function refreshHistory() {
    try {
      setHistory(await listInspections());
    } catch {
      setHistory([]);
    }
  }

  async function runInspection(
    nextFrames = frames,
    nextSphere = sphere,
    nextFlip = flip,
    nextName = partName,
    nextNear = nearLamp,
  ) {
    setBusy("Reconstructing normals, height, and defects.");
    setError(null);
    try {
      await wait(20);
      const lights = nextSphere || nextNear ? undefined : nextFrames.map((f) => clockLight(f.hour, 50));
      const inspected = inspectSet(
        nextFrames.map((f) => f.image),
        {
          lights,
          clockHours: nextFrames.map((f) => f.hour),
          sphere: nextSphere,
          nearLamp: nextSphere ? null : nextNear,
          flipRelief: nextFlip,
          tolerances,
          scale,
          maxSide: 400,
        },
      );
      setResult(inspected);
      setFrames(nextFrames);
      setSphere(nextSphere);
      setPartName(nextName);
      setPage("inspect");
      await saveInspection(nextName, inspected);
      await refreshHistory();
      return inspected;
    } catch (err) {
      setError(err instanceof Error ? err.message : "Inspection failed.");
      return null;
    } finally {
      setBusy(null);
    }
  }

  async function loadSample(id: string) {
    setBusy(`Loading ${id}.`);
    setError(null);
    try {
      const manifest = samples.find((s) => s.id === id) ?? ((await fetch(`./samples/${id}/manifest.json`).then((r) => r.json())) as SampleManifest);
      const loaded = await framesFromManifest(manifest);
      setBusy(null);
      await runInspection(loaded, manifest.sphere ?? null, false, manifest.title, null);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Could not open the sample.");
      setBusy(null);
    }
  }

  async function openSaved(id: string) {
    const saved = await loadInspection(id);
    if (!saved) return;
    setPartName(saved.name);
    setResult(saved.result);
    setPage("inspect");
  }

  return (
    <div className="app">
      <header className="top">
        <div className="brand">
          RakeGauge
          <span>Fixed camera. Moving lamp. Surface inspection.</span>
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
              ["history", "History"],
              ["batch", "Batch"],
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
            <Bench samples={samples} history={history} onSample={loadSample} onCapture={() => setPage("capture")} onUpload={() => setPage("upload")} />
          )}
          {page === "capture" && <Capture frames={frames} setFrames={setFrames} onReady={() => runInspection()} />}
          {page === "upload" && (
            <Upload
              frames={frames}
              setFrames={setFrames}
              sphere={sphere}
              setSphere={setSphere}
              nearLamp={nearLamp}
              setNearLamp={setNearLamp}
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
          {page === "history" && (
            <HistoryView
              history={history}
              onOpen={openSaved}
              onDelete={async (id) => {
                await deleteInspection(id);
                await refreshHistory();
              }}
            />
          )}
          {page === "batch" && (
            <BatchView
              samples={samples}
              jobs={batch}
              setJobs={setBatch}
              currentFrames={frames}
              currentName={partName}
              sphere={sphere}
              onRun={async () => {
                setBusy("Running the batch.");
                setError(null);
                const next = [...batch];
                for (let i = 0; i < next.length; i++) {
                  try {
                    const inspected = inspectSet(next[i].frames.map((f) => f.image), {
                      lights: next[i].sphere ? undefined : next[i].frames.map((f) => clockLight(f.hour, 50)),
                      sphere: next[i].sphere,
                      tolerances,
                      scale,
                      maxSide: 400,
                    });
                    await saveInspection(next[i].name, inspected);
                    next[i] = {
                      ...next[i],
                      status: "done",
                      grade: inspected.grade,
                      defects: inspected.defects.filter((d) => d.kind !== "texture").length,
                    };
                  } catch (err) {
                    next[i] = { ...next[i], status: "failed", error: err instanceof Error ? err.message : "Failed" };
                  }
                  setBatch([...next]);
                }
                await refreshHistory();
                setBusy(null);
              }}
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

async function framesFromManifest(manifest: SampleManifest): Promise<Frame[]> {
  const loaded: Frame[] = [];
  for (let i = 0; i < manifest.files.length; i++) {
    const image = await decodeToLinear(`./samples/${manifest.id}/${manifest.files[i]}`);
    loaded.push({
      id: `${manifest.id}-${i}`,
      image,
      preview: previewFromLinear(image),
      hour: HOURS[i] ?? 12,
    });
  }
  return loaded;
}

function Bench(props: {
  samples: SampleManifest[];
  history: SavedInspection[];
  onSample: (id: string) => void;
  onCapture: () => void;
  onUpload: () => void;
}) {
  return (
    <div className="stack">
      <div>
        <h1>Read the surface under raking light</h1>
        <p className="lede">
          Brace the camera. Move a separate lamp and take one photo per direction. The maps sit on a
          neutral gray surround so brightness and relief can be judged without a tinted background.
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
      <h2>Saved on this device</h2>
      {props.history.length === 0 ? (
        <div className="empty">No inspection has been saved on this device yet.</div>
      ) : (
        <table>
          <thead><tr><th>Part</th><th>Grade</th><th>Defects</th><th>When</th></tr></thead>
          <tbody>
            {props.history.slice(0, 8).map((row) => (
              <tr key={row.id}>
                <td>{row.name}</td>
                <td className={`grade-${row.grade}`}>{row.grade}</td>
                <td className="mono">{row.defectCount}</td>
                <td className="mono">{new Date(row.createdAt).toLocaleString()}</td>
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
  const [motion, setMotion] = useState(0);
  const [quality, setQuality] = useState<LiveQuality | null>(null);
  const [override, setOverride] = useState(false);
  const hour = HOURS[props.frames.length] ?? 12;
  const bridge = nativeBridge();
  const firstFrameId = props.frames[0]?.id ?? "";
  const referenceGray = useMemo(
    () => (props.frames[0] ? rgbToGray(props.frames[0].image) : null),
    [firstFrameId, props.frames],
  );

  useEffect(() => {
    if (!bridge?.motion) return;
    const id = window.setInterval(() => setMotion(bridge.motion?.() ?? 0), 250);
    return () => window.clearInterval(id);
  }, [bridge]);

  useEffect(() => {
    if (!bridge?.setGhost) return;
    const preview = props.frames[0]?.preview;
    if (!preview) {
      bridge.clearGhost?.();
      return;
    }
    const comma = preview.indexOf(",");
    if (comma >= 0) bridge.setGhost(preview.slice(comma + 1));
  }, [bridge, props.frames]);

  useEffect(() => {
    if (!live || bridge?.requestCapture) return;
    const id = window.setInterval(() => {
      const video = videoRef.current;
      if (!video || !video.videoWidth) return;
      const canvas = document.createElement("canvas");
      canvas.width = video.videoWidth;
      canvas.height = video.videoHeight;
      const ctx = canvas.getContext("2d", { willReadFrequently: true });
      if (!ctx) return;
      ctx.drawImage(video, 0, 0);
      const pixels = ctx.getImageData(0, 0, canvas.width, canvas.height);
      setQuality(scoreFrame(grayFromRgba(pixels.data, canvas.width, canvas.height), referenceGray));
    }, 400);
    return () => window.clearInterval(id);
  }, [live, bridge, referenceGray]);

  async function start() {
    if (bridge?.requestCapture) {
      setLive(true);
      setMessage(bridge.cameraLocked?.() ? "Native camera is locked for exposure, focus, and white balance." : "Native camera is ready.");
      return;
    }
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
    if (bridge?.motion && (bridge.motion() ?? 0) > 0.35) {
      setMessage("The phone is moving. Wait until the steadiness meter settles.");
      return;
    }
    if (bridge?.requestCapture) {
      const encoded = await new Promise<string>((resolve) => {
        (window as unknown as { __rakegaugeFrame?: (value: string) => void }).__rakegaugeFrame = resolve;
        bridge.requestCapture?.();
      });
      if (!encoded) {
        setMessage("The native camera did not return a frame.");
        return;
      }
      const blob = await (await fetch(`data:image/jpeg;base64,${encoded}`)).blob();
      const image = await decodeToLinear(blob);
      const scored = scoreFrame(rgbToGray(image), referenceGray);
      setQuality(scored);
      if (!scored.ready && !override) {
        setMessage(`${scored.notes.join(" ")} Retake, or allow this frame.`);
        return;
      }
      props.setFrames([
        ...props.frames,
        { id: `cap-${Date.now()}`, image, preview: `data:image/jpeg;base64,${encoded}`, hour },
      ]);
      setOverride(false);
      return;
    }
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
    const scored = scoreFrame(rgbToGray(image), referenceGray);
    setQuality(scored);
    if (!scored.ready && !override) {
      setMessage(`${scored.notes.join(" ")} Retake, or allow this frame.`);
      return;
    }
    props.setFrames([
      ...props.frames,
      { id: `cap-${Date.now()}`, image, preview: canvas.toDataURL("image/jpeg", 0.7), hour },
    ]);
    setOverride(false);
    setMessage(`Frame ${props.frames.length + 1} kept. Move the lamp to the next clock position.`);
  }

  const unsteady = motion > 0.35;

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
            {bridge?.requestCapture && props.frames.at(-1) ? (
              <img src={props.frames.at(-1)?.preview} alt="Last captured frame" />
            ) : (
              <video ref={videoRef} playsInline muted />
            )}
            {props.frames[0] && !bridge?.requestCapture && (
              <div className="ghost">
                <img src={props.frames[0].preview} alt="First frame, used as an alignment guide" />
              </div>
            )}
          </div>
          <div className="capture-bar">
            {!live && <button className="btn" onClick={start}>Open camera</button>}
            <button className="btn" onClick={() => void shoot()} disabled={!live || props.frames.length >= 8 || unsteady}>
              Capture {clockLabel(hour)}
            </button>
            <button className="btn secondary" onClick={() => props.setFrames(props.frames.slice(0, -1))} disabled={!props.frames.length}>Retake last</button>
            <button className="btn secondary" onClick={() => setOverride(true)} disabled={override}>Allow a weak frame</button>
          </div>
          <p className="muted">{message}</p>
          {bridge?.motion && <p className={`meter ${unsteady ? "bad" : ""}`}>Steadiness {motion.toFixed(2)} {unsteady ? "· hold still" : "· steady enough"}</p>}
          {quality && (
            <div className="meters">
              <p className={`meter ${quality.brightness < 0.08 ? "bad" : ""}`}>Light {quality.brightness.toFixed(2)}</p>
              <p className={`meter ${quality.sharpness < 0.00002 ? "bad" : ""}`}>Sharpness {quality.sharpness.toExponential(1)}</p>
              <p className={`meter ${quality.clipped > 0.04 ? "bad" : ""}`}>Clipped {(quality.clipped * 100).toFixed(1)}%</p>
              <p className={`meter ${quality.drift != null && quality.drift > 0.045 ? "bad" : ""}`}>
                Drift {quality.drift == null ? "first frame" : quality.drift.toFixed(3)}
              </p>
            </div>
          )}
        </div>
        <div>
          <h2>Lamp position</h2>
          <Clock hour={hour} done={props.frames.length} />
          <ol className="clock-list">
            {HOURS.map((item, index) => (
              <li key={item} className={index < props.frames.length ? "done" : index === props.frames.length ? "next" : ""}>
                {clockLabel(item)} {index < props.frames.length ? "kept" : index === props.frames.length ? "next" : ""}
              </li>
            ))}
          </ol>
          <p className="mono">{props.frames.length} of 8 frames</p>
          <p className="muted">Keep the phone and the part still. Move only the lamp. A weak frame is refused unless you allow it.</p>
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
  nearLamp: NearLampSetup | null;
  setNearLamp: (setup: NearLampSetup | null) => void;
  onReady: () => void;
}) {
  const [marking, setMarking] = useState(false);
  const [cameraMm, setCameraMm] = useState("280");
  const [lampMm, setLampMm] = useState("220");
  const [mmPerPx, setMmPerPx] = useState("0.12");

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
      <div>
        <h2>Near lamp</h2>
        <p className="muted">Use this when the lamp is close to the part. Distances are operator estimates. Depth stays relative unless a scale is also set.</p>
        <div className="row">
          <div className="field"><label>Camera to part, mm</label><input value={cameraMm} onChange={(e) => setCameraMm(e.target.value)} /></div>
          <div className="field"><label>Lamp to part, mm</label><input value={lampMm} onChange={(e) => setLampMm(e.target.value)} /></div>
          <div className="field"><label>Approx. mm per pixel</label><input value={mmPerPx} onChange={(e) => setMmPerPx(e.target.value)} /></div>
        </div>
        <div className="row">
          <button className="btn secondary" onClick={() => {
            const cameraDistanceMm = Number(cameraMm);
            const lampDistanceMm = Number(lampMm);
            const mmPerPixel = Number(mmPerPx);
            if (cameraDistanceMm > 20 && lampDistanceMm > 20 && mmPerPixel > 0) {
              props.setNearLamp({ cameraDistanceMm, lampDistanceMm, slantDeg: 50, mmPerPixel });
            }
          }}>Use near-lamp model</button>
          <button className="btn secondary" onClick={() => props.setNearLamp(null)}>Use directional clock lights</button>
        </div>
        <p className="mono">{props.nearLamp ? `Near lamp on · camera ${props.nearLamp.cameraDistanceMm} mm · lamp ${props.nearLamp.lampDistanceMm} mm` : "Directional clock lights"}</p>
      </div>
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
  const [profileEnds, setProfileEnds] = useState<{ x: number; y: number }[]>([]);

  const result = props.result;
  useEffect(() => {
    if (!result) return;
    const first = result.defects.find((d) => d.kind !== "texture") ?? result.defects[0];
    setSelected(first?.id ?? null);
  }, [result]);
  useEffect(() => {
    if (!result || !canvasRef.current) return;
    paintMap(canvasRef.current, result.maps, mode, result.defects, light, selected, result.holdoutMap);
    const ctx = canvasRef.current.getContext("2d");
    if (!ctx || profileEnds.length === 0) return;
    ctx.strokeStyle = "#e0b15a";
    ctx.fillStyle = "#e0b15a";
    ctx.lineWidth = 1.5;
    for (const point of profileEnds) {
      ctx.beginPath();
      ctx.arc(point.x, point.y, 3.5, 0, Math.PI * 2);
      ctx.fill();
    }
    if (profileEnds.length === 2) {
      ctx.beginPath();
      ctx.moveTo(profileEnds[0].x, profileEnds[0].y);
      ctx.lineTo(profileEnds[1].x, profileEnds[1].y);
      ctx.stroke();
    }
  }, [result, mode, light, selected, profileEnds]);

  const profile = useMemo(() => {
    if (!result) return [];
    if (profileEnds.length === 2) return sampleProfile(result.maps.residual, result.maps.width, result.maps.height, profileEnds[0], profileEnds[1]);
    if (!selected) return [];
    const defect = result.defects.find((d) => d.id === selected);
    if (!defect) return [];
    const y = Math.max(0, Math.min(result.maps.height - 1, Math.round(defect.cy)));
    const values: number[] = [];
    for (let x = 0; x < result.maps.width; x++) values.push(result.maps.residual[y * result.maps.width + x]);
    return values;
  }, [result, selected, profileEnds]);

  if (!result) {
    return <div className="empty">No inspection yet. Open a sample, capture a set, or upload photos.</div>;
  }

  function exportHtml() {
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

  async function exportPdf() {
    const canvas = canvasRef.current;
    if (!canvas || !result) return;
    paintMap(canvas, result.maps, "defects", result.defects, light, selected, result.holdoutMap);
    const jpeg = await canvasJpeg(canvas);
    const pdf = buildReportPdf({
      partName: props.partName,
      result,
      tolerances: props.tolerances,
      scale: props.scale,
      jpeg: jpeg.bytes,
      imageWidth: jpeg.width,
      imageHeight: jpeg.height,
    });
    const filename = `${props.partName.replace(/\s+/g, "-")}-report.pdf`;
    const bridge = nativeBridge();
    if (bridge?.share) {
      const buf = new Uint8Array(await pdf.arrayBuffer());
      let binary = "";
      for (let i = 0; i < buf.length; i++) binary += String.fromCharCode(buf[i]);
      bridge.share(filename, btoa(binary), "application/pdf");
      return;
    }
    downloadBlob(filename, pdf);
  }

  return (
    <div className="stack">
      <div className="inspect-head">
        <div>
          <h1>{props.partName}</h1>
          <p className={`grade-${result.grade}`}>Grade {result.grade}. {result.defects.filter((d) => d.kind !== "texture").length} shape defects. Hold-out residual {result.holdoutMae.toFixed(3)}.</p>
        </div>
        <div className="field">
          <label htmlFor="part">Part name</label>
          <input id="part" value={props.partName} onChange={(e) => props.setPartName(e.target.value)} />
        </div>
      </div>
      <div className="results">
        <div>
          <div className="maps" role="tablist">
            {(["photo", "albedo", "normals", "height", "curvature", "residual", "defects", "relight", "holdout", "confidence"] as MapMode[]).map((item) => (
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
              onClick={(e) => {
                if (!result) return;
                const rect = e.currentTarget.getBoundingClientRect();
                const x = ((e.clientX - rect.left) / rect.width) * result.maps.width;
                const y = ((e.clientY - rect.top) / rect.height) * result.maps.height;
                setProfileEnds((prev) => (prev.length >= 2 ? [{ x, y }] : [...prev, { x, y }]));
              }}
            />
          </div>
          {mode === "relight" && <p className="muted">Drag across the map to move the inspection light.</p>}
          {mode === "holdout" && <p className="muted">Brighter pixels are places where the recovered normals predict the photos poorly. This is a fit check, not a depth map.</p>}
          {mode === "confidence" && <p className="muted">Darker pixels kept fewer light readings after shadow and glare rejection. Treat those normals as weaker.</p>}
          <h2>Cross-section</h2>
          <Profile values={profile} />
          <p className="muted">
            {profileEnds.length === 2
              ? "Residual height along the line between the two clicks."
              : "Click two points on the map to draw a profile. Until then, the line follows the selected defect row."}
            {" "}Depth is {props.scale ? "scaled" : "relative"}.
          </p>
          <button className="btn secondary" onClick={() => setProfileEnds([])}>Clear profile</button>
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
            <p className="mono">Defect area {defectAreaPercent(result).toFixed(2)}% of the map</p>
            <p className="muted">Light mode: {result.lightMode}. Alignment includes rotation.</p>
            <LightPlot lights={result.lights.map((light) => light.direction)} />
            <table>
              <thead><tr><th>Frame</th><th>Shift</th><th>Turn</th><th>Score</th></tr></thead>
              <tbody>
                {result.alignment.map((row) => (
                  <tr key={row.index}>
                    <td className="mono">{row.index + 1}</td>
                    <td className="mono">{Math.hypot(row.dx, row.dy).toFixed(2)} px</td>
                    <td className="mono">{(row.angleDeg ?? 0).toFixed(2)} deg</td>
                    <td className="mono">{row.score.toFixed(2)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          <div>
            <h2>Capture notes</h2>
            {result.warnings.map((w) => <p key={w.code + w.message} className={`notice ${w.level}`}>{w.message}</p>)}
            {result.notes.map((note) => <p key={note} className="muted">{note}</p>)}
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
            <button className="btn" onClick={() => void exportPdf()}>Export PDF</button>
            <button className="btn secondary" onClick={exportHtml}>Export HTML</button>
            <button className="btn secondary" onClick={() => {
              const canvas = canvasRef.current;
              if (!canvas) return;
              canvas.toBlob((blob) => {
                if (blob) downloadBlob(`${props.partName.replace(/\s+/g, "-")}-${mode}.png`, blob);
              }, "image/png");
            }}>Save map</button>
            <button className="btn secondary" onClick={props.onFlip}>{props.flip ? "Relief flipped" : "Flip relief"}</button>
            <button className="btn secondary" onClick={props.onKeepReference}>Use as reference</button>
            <button className="btn secondary" onClick={props.onKeepEarlier}>Keep as earlier</button>
          </div>
        </div>
      </div>
    </div>
  );
}

function HistoryView(props: { history: SavedInspection[]; onOpen: (id: string) => void; onDelete: (id: string) => void }) {
  if (props.history.length === 0) return <div className="empty">No saved inspection is on this device.</div>;
  return (
    <div className="stack">
      <h1>Inspection history</h1>
      <p className="lede">Inspections stay on this device. Opening one restores the maps and the defect list.</p>
      <div className="history-list">
        {props.history.map((row) => (
          <article key={row.id} className="history-row">
            <div>
              <strong>{row.name}</strong>
              <p className="mono">
                <span className={`grade-${row.grade}`}>{row.grade}</span>
                {" · "}{row.defectCount} defects · hold-out {row.holdoutMae.toFixed(3)}
              </p>
              <p className="muted mono">{new Date(row.createdAt).toLocaleString()}</p>
            </div>
            <div className="row">
              <button className="btn secondary" onClick={() => props.onOpen(row.id)}>Open</button>
              <button className="btn secondary" onClick={() => props.onDelete(row.id)}>Delete</button>
            </div>
          </article>
        ))}
      </div>
    </div>
  );
}

function BatchView(props: {
  samples: SampleManifest[];
  jobs: BatchJob[];
  setJobs: (jobs: BatchJob[]) => void;
  currentFrames: Frame[];
  currentName: string;
  sphere: SphereMark | null;
  onRun: () => void;
}) {
  const [picked, setPicked] = useState<string[]>([]);
  return (
    <div className="stack">
      <h1>Batch inspection</h1>
      <p className="lede">Queue several sets and run the same pipeline on each. Results are saved to history.</p>
      <div className="sample-list">
        {props.samples.map((sample) => (
          <label key={sample.id}>
            <span>
              <input
                type="checkbox"
                checked={picked.includes(sample.id)}
                onChange={(e) => setPicked(e.target.checked ? [...picked, sample.id] : picked.filter((id) => id !== sample.id))}
              />{" "}
              {sample.title}
            </span>
            <small>{sample.license}</small>
          </label>
        ))}
      </div>
      <div className="row">
        <button className="btn secondary" onClick={() => void addSamples()}>Add selected samples</button>
        <button className="btn secondary" disabled={props.currentFrames.length < 4} onClick={() => {
          props.setJobs([
            ...props.jobs,
            { id: `cur-${Date.now()}`, name: props.currentName, frames: props.currentFrames, sphere: props.sphere, status: "queued" },
          ]);
        }}>Add current frames</button>
        <button className="btn" disabled={props.jobs.length === 0} onClick={props.onRun}>Run batch</button>
      </div>
      {props.jobs.length === 0 ? <div className="empty">The batch is empty.</div> : (
        <table>
          <thead><tr><th>Part</th><th>Status</th><th>Grade</th><th>Defects</th></tr></thead>
          <tbody>
            {props.jobs.map((job) => (
              <tr key={job.id}>
                <td>{job.name}</td>
                <td>{job.status}{job.error ? ` · ${job.error}` : ""}</td>
                <td className={job.grade ? `grade-${job.grade}` : ""}>{job.grade ?? "—"}</td>
                <td className="mono">{job.defects ?? "—"}</td>
              </tr>
            ))}
          </tbody>
        </table>
      )}
    </div>
  );

  async function addSamples() {
    const jobs = [...props.jobs];
    for (const id of picked) {
      const manifest = props.samples.find((s) => s.id === id);
      if (!manifest) continue;
      jobs.push({
        id: `${id}-${Date.now()}`,
        name: manifest.title,
        frames: await framesFromManifest(manifest),
        sphere: manifest.sphere ?? null,
        status: "queued",
      });
    }
    props.setJobs(jobs);
  }
}

function CompareView({ current, reference }: { current: InspectionResult | null; reference: InspectionResult | null }) {
  const [compared, setCompared] = useState<CompareResult | null>(null);
  if (!current || !reference) {
    return <div className="empty">Open a reference inspection and keep it, then open the candidate and compare.</div>;
  }
  return (
    <div className="stack">
      <h1>Reference comparison</h1>
      <p className="lede">The candidate residual is aligned to the reference with rotation and translation. Marks that exist on both parts are treated as shared, not as new damage.</p>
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
      <p>Phone JPEGs are converted from sRGB to linear light before the solve. Frames are aligned for rotation and translation. Dark shadow readings and glare are dropped, and a second residual pass removes moderate highlights when enough lights remain.</p>
      <p>The earlier 32.7 degree statuette figure was not a usable accuracy measurement. The laser scan is not registered to the camera, the comparison used a guessed working distance, and the scan normals were unsigned. Against the published near-light solver on the same photographs, the current near-lamp reconstruction differs by 25.1 degrees mean. That is a comparison with another reconstruction, not with the scan.</p>
      <p>On eight intensity-normalized DiLiGenT views, mean normal error is 16.0 degrees, against 16.7 degrees for a plain least-squares baseline on the same lights. The ball falls from 44.7 degrees to 3.0 degrees once calibrated frames are no longer equalized. These figures describe those sets. They are not a general accuracy claim.</p>
      <p>On 18 real washer photographs, detected boxes covered about 10 percent of the labeled defect pixels. Every one of those samples was flagged as glossy. A clean synthetic plate is not evidence that polished metal will be read correctly.</p>
      <p>Automatic light estimation was measured and not offered as a control. On the same statuette, estimated directions missed the calibrated directions by about 20 degrees after the best rotation. On a synthetic plate the miss was larger, and the recovered normals were worse than with known lights.</p>
      <p>Glossy paint, polished metal, glass, and mirrors break the matte-surface assumption. Depth is relative unless a scale is entered. The hold-out residual checks whether the normals predict the photos. It is not a depth tolerance.</p>
      <p>A matte or shiny sphere can estimate each light direction. Without a sphere, the clock position is used. Near-lamp mode uses estimated camera and lamp distances when the lamp is close to the part.</p>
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

function defectAreaPercent(result: InspectionResult): number {
  const area = result.defects.filter((d) => d.kind !== "texture").reduce((sum, d) => sum + d.areaPx, 0);
  return (100 * area) / Math.max(1, result.maps.width * result.maps.height);
}

function sampleProfile(
  residual: Float32Array,
  width: number,
  height: number,
  a: { x: number; y: number },
  b: { x: number; y: number },
): number[] {
  const steps = Math.max(2, Math.round(Math.hypot(b.x - a.x, b.y - a.y)));
  const values: number[] = [];
  for (let i = 0; i <= steps; i++) {
    const t = i / steps;
    const x = Math.max(0, Math.min(width - 1, Math.round(a.x + (b.x - a.x) * t)));
    const y = Math.max(0, Math.min(height - 1, Math.round(a.y + (b.y - a.y) * t)));
    values.push(residual[y * width + x]);
  }
  return values;
}

function LightPlot({ lights }: { lights: Vec3[] }) {
  return (
    <svg className="light-plot" viewBox="0 0 120 120" role="img" aria-label="Light directions">
      <circle cx="60" cy="60" r="46" fill="none" stroke="#4c5358" />
      <circle cx="60" cy="60" r="2" fill="#d0ae6a" />
      {lights.map((light, index) => (
        <circle key={index} cx={60 + light[0] * 42} cy={60 + light[1] * 42} r="3.5" fill="#eceae4" />
      ))}
    </svg>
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
    ctx.fillStyle = "#262a2d";
    ctx.fillRect(0, 0, 480, 92);
    if (!values.length) return;
    const min = Math.min(...values);
    const max = Math.max(...values);
    ctx.strokeStyle = "#d0ae6a";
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
