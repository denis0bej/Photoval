import type {
  FaceOut,
  FaceSearchOut,
  Festival,
  FestivalCreate,
  HideMeOut,
  JoinOut,
  MediaDetail,
  MediaOut,
  MediaPage,
  Member,
  Phase,
  RenderKind,
  RenderOut,
  StatsOut,
  TrackOut,
  UploadOut,
} from "./types";

const SESSION_KEY = "pv_session";
const ADMIN_KEY = "pv_admin_key";

export class ApiError extends Error {
  constructor(
    public status: number,
    message: string,
  ) {
    super(message);
  }
}

export function loadSession(): JoinOut | null {
  try {
    const raw = localStorage.getItem(SESSION_KEY);
    return raw ? (JSON.parse(raw) as JoinOut) : null;
  } catch {
    return null;
  }
}

export function saveSession(s: JoinOut | null) {
  try {
    if (s) localStorage.setItem(SESSION_KEY, JSON.stringify(s));
    else localStorage.removeItem(SESSION_KEY);
  } catch {
    /* private mode: session lives in memory + cookie only */
  }
}

export function getAdminKey(): string {
  try {
    return localStorage.getItem(ADMIN_KEY) ?? "";
  } catch {
    return "";
  }
}

export function setAdminKey(k: string) {
  try {
    localStorage.setItem(ADMIN_KEY, k);
  } catch {
    /* ignore */
  }
}

async function request<T>(path: string, init: RequestInit = {}, admin = false): Promise<T> {
  const headers = new Headers(init.headers);
  const s = loadSession();
  if (s?.token) headers.set("Authorization", `Bearer ${s.token}`);
  if (admin) headers.set("X-Admin-Key", getAdminKey());
  if (init.body && !(init.body instanceof FormData)) headers.set("Content-Type", "application/json");
  const res = await fetch(`/api${path}`, { ...init, headers, credentials: "same-origin" });
  if (!res.ok) {
    let msg = res.statusText;
    try {
      const body = await res.json();
      msg = typeof body.detail === "string" ? body.detail : JSON.stringify(body.detail);
    } catch {
      /* not json */
    }
    throw new ApiError(res.status, msg);
  }
  if (res.status === 204) return undefined as T;
  return (await res.json()) as T;
}

/** Upload with progress (fetch has no upload progress events). */
function uploadXhr<T>(path: string, form: FormData, onProgress: (p: number) => void): Promise<T> {
  return new Promise((resolve, reject) => {
    const xhr = new XMLHttpRequest();
    xhr.open("POST", `/api${path}`);
    const s = loadSession();
    if (s?.token) xhr.setRequestHeader("Authorization", `Bearer ${s.token}`);
    xhr.upload.onprogress = (e) => e.lengthComputable && onProgress(e.loaded / e.total);
    xhr.onload = () => {
      if (xhr.status >= 200 && xhr.status < 300) resolve(JSON.parse(xhr.responseText) as T);
      else {
        let msg = xhr.statusText;
        try {
          msg = JSON.parse(xhr.responseText).detail ?? msg;
        } catch {
          /* ignore */
        }
        reject(new ApiError(xhr.status, msg));
      }
    };
    xhr.onerror = () => reject(new ApiError(0, "Network error — check your connection"));
    xhr.send(form);
  });
}

export const api = {
  festival: (code: string) => request<Festival>(`/festivals/${encodeURIComponent(code)}`),
  join: (code: string, nickname: string) =>
    request<JoinOut>(`/festivals/${encodeURIComponent(code)}/join`, {
      method: "POST",
      body: JSON.stringify({ nickname }),
    }),
  me: () => request<JoinOut>("/me"),

  media: (opts: { phase?: Phase; cursor?: string | null; mine?: boolean } = {}) => {
    const q = new URLSearchParams();
    if (opts.phase) q.set("phase", opts.phase);
    if (opts.cursor) q.set("cursor", opts.cursor);
    if (opts.mine) q.set("mine", "true");
    return request<MediaPage>(`/media?${q}`);
  },
  mediaDetail: (id: string) => request<MediaDetail>(`/media/${id}`),
  setPrivate: (id: string, is_private: boolean) =>
    request<MediaOut>(`/media/${id}`, { method: "PATCH", body: JSON.stringify({ is_private }) }),
  deleteMedia: (id: string) => request<void>(`/media/${id}`, { method: "DELETE" }),
  upload: (files: File[], takenAt: (string | null)[], isPrivate: boolean, onProgress: (p: number) => void) => {
    const form = new FormData();
    files.forEach((f) => form.append("files", f, f.name));
    form.append("taken_at", JSON.stringify(takenAt));
    form.append("is_private", String(isPrivate));
    return uploadXhr<UploadOut>("/media", form, onProgress);
  },

  faceSearch: (selfie: Blob) => {
    const form = new FormData();
    form.append("selfie", selfie, "selfie.jpg");
    form.append("consent", "true");
    return request<FaceSearchOut>("/search/face", { method: "POST", body: form });
  },
  hideMe: (selfie: Blob) => {
    const form = new FormData();
    form.append("selfie", selfie, "selfie.jpg");
    form.append("consent", "true");
    return request<HideMeOut>("/search/face/hide-me", { method: "POST", body: form });
  },
  addAppearances: (media_ids: string[]) =>
    request<void>("/appearances", { method: "POST", body: JSON.stringify({ media_ids }) }),
  removeAppearance: (mediaId: string) => request<void>(`/appearances/${mediaId}`, { method: "DELETE" }),
  myPhotos: () => request<MediaOut[]>("/me/photos"),

  members: (q: string) => request<Member[]>(`/members?q=${encodeURIComponent(q)}`),
  tag: (faceId: string, memberId: string) =>
    request<FaceOut>(`/faces/${faceId}/tag`, { method: "POST", body: JSON.stringify({ member_id: memberId }) }),
  untag: (faceId: string) => request<FaceOut>(`/faces/${faceId}/tag`, { method: "DELETE" }),

  createRender: (kind: Exclude<RenderKind, "recap">) =>
    request<RenderOut>("/renders", { method: "POST", body: JSON.stringify({ kind }) }),
  render: (id: string) => request<RenderOut>(`/renders/${id}`),
  myRenders: () => request<RenderOut[]>("/me/renders"),

  admin: {
    festivals: () => request<Festival[]>("/admin/festivals", {}, true),
    createFestival: (body: FestivalCreate, logo: File) => {
      const form = new FormData();
      form.append("name", body.name);
      if (body.code) form.append("code", body.code);
      form.append("start_at", body.start_at);
      form.append("end_at", body.end_at);
      form.append("timezone", body.timezone);
      form.append("logo", logo, logo.name);
      return request<Festival>("/admin/festivals", { method: "POST", body: form }, true);
    },
    uploadLogo: (festivalId: string, logo: File) => {
      const form = new FormData();
      form.append("logo", logo, logo.name);
      return request<Festival>(`/admin/festivals/${festivalId}/logo`, { method: "POST", body: form }, true);
    },
    uploadTrack: (festivalId: string, file: File, title: string) => {
      const form = new FormData();
      form.append("file", file, file.name);
      form.append("title", title);
      return request<TrackOut>(`/admin/festivals/${festivalId}/tracks`, { method: "POST", body: form }, true);
    },
    deleteTrack: (festivalId: string, trackId: string) =>
      request<void>(`/admin/festivals/${festivalId}/tracks/${trackId}`, { method: "DELETE" }, true),
    recap: (festivalId: string) =>
      request<RenderOut>(`/admin/festivals/${festivalId}/recap`, { method: "POST" }, true),
    stats: (festivalId: string) => request<StatsOut>(`/admin/festivals/${festivalId}/stats`, {}, true),
  },
};
