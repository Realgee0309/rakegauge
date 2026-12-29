import type { InspectionResult } from "../pipeline/types";

const DB = "rakegauge";
const STORE = "inspections";

export interface SavedInspection {
  id: string;
  name: string;
  createdAt: string;
  grade: InspectionResult["grade"];
  defectCount: number;
  holdoutMae: number;
  result: InspectionResult;
}

function openDb(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    const req = indexedDB.open(DB, 1);
    req.onupgradeneeded = () => {
      const db = req.result;
      if (!db.objectStoreNames.contains(STORE)) db.createObjectStore(STORE, { keyPath: "id" });
    };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error ?? new Error("Could not open the inspection store."));
  });
}

export async function saveInspection(name: string, result: InspectionResult): Promise<SavedInspection> {
  const record: SavedInspection = {
    id: `${Date.now()}-${Math.random().toString(16).slice(2)}`,
    name,
    createdAt: new Date().toISOString(),
    grade: result.grade,
    defectCount: result.defects.filter((d) => d.kind !== "texture").length,
    holdoutMae: result.holdoutMae,
    result,
  };
  const db = await openDb();
  await request(db, "readwrite", (store) => store.put(serialize(record)));
  db.close();
  return record;
}

export async function listInspections(): Promise<SavedInspection[]> {
  const db = await openDb();
  const rows = await request<SavedInspection[]>(db, "readonly", (store) => store.getAll());
  db.close();
  return rows.map(deserialize).sort((a, b) => b.createdAt.localeCompare(a.createdAt));
}

export async function loadInspection(id: string): Promise<SavedInspection | null> {
  const db = await openDb();
  const row = await request<SavedInspection | undefined>(db, "readonly", (store) => store.get(id));
  db.close();
  return row ? deserialize(row) : null;
}

export async function deleteInspection(id: string): Promise<void> {
  const db = await openDb();
  await request(db, "readwrite", (store) => store.delete(id));
  db.close();
}

function request<T>(db: IDBDatabase, mode: IDBTransactionMode, run: (store: IDBObjectStore) => IDBRequest): Promise<T> {
  return new Promise((resolve, reject) => {
    const tx = db.transaction(STORE, mode);
    const req = run(tx.objectStore(STORE));
    req.onsuccess = () => resolve(req.result as T);
    req.onerror = () => reject(req.error ?? new Error("Inspection store request failed."));
  });
}

const MAP_KEYS = ["albedo", "nx", "ny", "nz", "heightMap", "curvature", "residual", "confidence", "preview"] as const;

function serialize(record: SavedInspection): unknown {
  const maps = record.result.maps;
  const packed: Record<string, unknown> = { ...maps };
  for (const key of MAP_KEYS) packed[key] = Array.from(maps[key]);
  return {
    ...record,
    result: {
      ...record.result,
      maps: packed,
      holdoutMap: Array.from(record.result.holdoutMap),
    },
  };
}

function deserialize(record: SavedInspection): SavedInspection {
  const maps = record.result.maps as unknown as Record<string, number[] | number>;
  const restored = { ...record.result.maps };
  for (const key of MAP_KEYS) {
    restored[key] = Float32Array.from(maps[key] as number[]);
  }
  return {
    ...record,
    result: {
      ...record.result,
      maps: restored,
      holdoutMap: Float32Array.from(record.result.holdoutMap as unknown as number[]),
    },
  };
}
