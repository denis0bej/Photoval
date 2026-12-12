import { clearVaultKey } from "./faceVault";
import type {
  FaceDiscoverableOut,
  FaceOut,
  FaceProbeOut,
  FaceSearchOut,
  FestivalAssetOut,
  Festival,
  FestivalCreate,
  FestivalEventIn,
  FestivalEventOut,
  HideMeOut,
  JoinOut,
  MediaDetail,
  MediaOut,
  MediaPage,
  Member,
  MyFestivalOut,
  Organizer,
  OrganizerLoginIn,
  OrganizerSignupIn,
  Phase,
  ProbeTarget,
  PlanOut,
  PublicUrlOut,
  RenderCandidatesOut,
  RenderIn,
  RenderOut,
  StatsOut,
  TrackOut,
  UploadOut,
  WrappedOut,
} from "./types";

const SESSION_KEY = "pv_session";
const FACE_PROFILE_PREFIX = "pv_face_profile:";

export interface LocalFaceProfile {
  vectors: number[][];
  savedAt: string;
}

export function faceProfileKey(member: { id: string; user_id?: string | null } | null | undefined): string {
  return member?.user_id || member?.id || "";
}

export function loadFaceProfile(primaryKey: string, fallbackKey?: string): LocalFaceProfile | null {
  for (const key of [primaryKey, fallbackKey]) {
    if (!key) continue;
    try {
      const raw = localStorage.getItem(FACE_PROFILE_PREFIX + key);
      if (!raw) continue;
      const parsed = JSON.parse(raw) as LocalFaceProfile;
      if (Array.isArray(parsed?.vectors) && parsed.vectors.length > 0) return parsed;
    } catch {
      /* ignore */
    }
  }
  return null;
}

export function saveFaceProfile(key: string, vectors: number[][]) {
  if (!key) return;
  try {
    const profile: LocalFaceProfile = { vectors, savedAt: new Date().toISOString() };
    localStorage.setItem(FACE_PROFILE_PREFIX + key, JSON.stringify(profile));
  } catch {
    /* ignore storage quota / private mode */
  }
}

export function clearFaceProfile(key?: string, fallbackKey?: string) {
  try {
    if (key) {
      localStorage.removeItem(FACE_PROFILE_PREFIX + key);
      if (fallbackKey && fallbackKey !== key) localStorage.removeItem(FACE_PROFILE_PREFIX + fallbackKey);
    } else {
      for (const k of Object.keys(localStorage)) {
        if (k.startsWith(FACE_PROFILE_PREFIX)) localStorage.removeItem(k);
      }
    }
  } catch {
    /* ignore */
  }
}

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
    else {
      localStorage.removeItem(SESSION_KEY);
      // Signing out on this device wipes any locally stored face signature and vault key.
      clearFaceProfile();
      clearVaultKey();
    }
  } catch {
    /* private mode: session lives in memory + cookie only */
  }
}

async function request<T>(path: string, init: RequestInit = {}): Promise<T> {
  const headers = new Headers(init.headers);
  const s = loadSession();
  if (s?.token) headers.set("Authorization", `Bearer ${s.token}`);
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
  publicUrl: () => request<PublicUrlOut>("/public-url"),
  festival: (code: string) => request<Festival>(`/festivals/${encodeURIComponent(code)}`),
  join: (code: string, nickname: string, password: string, mode: "signup" | "login" = "signup") =>
    request<JoinOut>(`/festivals/${encodeURIComponent(code)}/join`, {
      method: "POST",
      body: JSON.stringify({ nickname, password, mode }),
    }),
  login: (username: string, password: string) =>
    request<JoinOut>("/auth/login", {
      method: "POST",
      body: JSON.stringify({ username, password }),
    }),
  me: () => request<JoinOut>("/me"),
  saveFaceVault: (face_vault: string | null) =>
    request<void>("/me/face-vault", { method: "PUT", body: JSON.stringify({ face_vault }) }),
  myFestivals: () => request<MyFestivalOut[]>("/me/festivals"),
  switchFestival: (body: { festival_id?: string; code?: string }) =>
    request<JoinOut>("/me/festivals/switch", { method: "POST", body: JSON.stringify(body) }),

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
  favorite: (id: string) => request<void>(`/media/${id}/favorite`, { method: "POST" }),
  unfavorite: (id: string) => request<void>(`/media/${id}/favorite`, { method: "DELETE" }),
  myFavorites: () => request<MediaOut[]>("/me/favorites"),
  upload: (files: File[], takenAt: (string | null)[], isPrivate: boolean, onProgress: (p: number) => void) => {
    const form = new FormData();
    files.forEach((f) => form.append("files", f, f.name));
    form.append("taken_at", JSON.stringify(takenAt));
    form.append("is_private", String(isPrivate));
    return uploadXhr<UploadOut>("/media", form, onProgress);
  },

  faceSearch: (selfies: Blob | Blob[], returnProfile = false) => {
    const form = new FormData();
    const list = Array.isArray(selfies) ? selfies : [selfies];
    if (list.length === 1) {
      form.append("selfie", list[0], "selfie.jpg");
    } else {
      list.forEach((b, i) => form.append("selfies", b, `pose_${i + 1}.jpg`));
    }
    form.append("consent", "true");
    if (returnProfile) form.append("return_profile", "true");
    return request<FaceSearchOut>("/search/face", { method: "POST", body: form });
  },
  faceProbe: (frame: Blob, target: ProbeTarget) => {
    const form = new FormData();
    form.append("frame", frame, "probe.jpg");
    form.append("target", target);
    form.append("consent", "true");
    return request<FaceProbeOut>("/search/face/probe", { method: "POST", body: form });
  },
  faceSearchVectors: (vectors: number[][]) =>
    request<FaceSearchOut>("/search/face/vectors", {
      method: "POST",
      body: JSON.stringify({ vectors, consent: true }),
    }),
  hideMe: (selfie: Blob) => {
    const form = new FormData();
    form.append("selfie", selfie, "selfie.jpg");
    form.append("consent", "true");
    return request<HideMeOut>("/search/face/hide-me", { method: "POST", body: form });
  },
  setFaceDiscoverable: (discoverable: boolean, vectors?: number[][]) =>
    request<FaceDiscoverableOut>("/search/face/discoverable", {
      method: "POST",
      body: JSON.stringify({
        discoverable,
        vectors: vectors && vectors.length > 0 ? vectors : null,
        consent: Boolean(vectors && vectors.length > 0),
      }),
    }),
  addAppearances: (media_ids: string[]) =>
    request<void>("/appearances", { method: "POST", body: JSON.stringify({ media_ids }) }),
  removeAppearance: (mediaId: string) => request<void>(`/appearances/${mediaId}`, { method: "DELETE" }),
  myPhotos: () => request<MediaOut[]>("/me/photos"),
  downloadMyPhotos: async (): Promise<void> => {
    const headers = new Headers();
    const s = loadSession();
    if (s?.token) headers.set("Authorization", `Bearer ${s.token}`);
    const res = await fetch("/api/me/photos/download", { headers, credentials: "same-origin" });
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
    const cd = res.headers.get("content-disposition") ?? "";
    const match = cd.match(/filename="([^"]+)"/i);
    const filename = match?.[1] ?? "photoval-photos-of-me.zip";
    const blob = await res.blob();
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = filename;
    document.body.appendChild(a);
    a.click();
    a.remove();
    window.setTimeout(() => URL.revokeObjectURL(url), 1000);
  },

  members: (q: string) => request<Member[]>(`/members?q=${encodeURIComponent(q)}`),
  tag: (faceId: string, memberId: string) =>
    request<FaceOut>(`/faces/${faceId}/tag`, { method: "POST", body: JSON.stringify({ member_id: memberId }) }),
  untag: (faceId: string) => request<FaceOut>(`/faces/${faceId}/tag`, { method: "DELETE" }),
  myTagged: () => request<MediaOut[]>("/me/tagged"),
  wrapped: () => request<WrappedOut>("/me/wrapped"),

  createRender: (body: RenderIn) => request<RenderOut>("/renders", { method: "POST", body: JSON.stringify(body) }),
  planRender: (body: RenderIn) => request<PlanOut>("/renders/plan", { method: "POST", body: JSON.stringify(body) }),
  renderCandidates: (with_me: boolean, by_me: boolean) =>
    request<RenderCandidatesOut>(`/renders/candidates?with_me=${with_me}&by_me=${by_me}`),
  tracks: () => request<TrackOut[]>("/tracks"),
  trackAudioUrl: (id: string) => `/api/tracks/${id}/audio`,
  render: (id: string) => request<RenderOut>(`/renders/${id}`),
  myRenders: () => request<RenderOut[]>("/me/renders"),

  /** Organizer accounts. The session is an httpOnly cookie, so there is nothing to store here. */
  organizer: {
    signup: (body: OrganizerSignupIn) =>
      request<Organizer>("/organizers/signup", { method: "POST", body: JSON.stringify(body) }),
    login: (body: OrganizerLoginIn) =>
      request<Organizer>("/organizers/login", { method: "POST", body: JSON.stringify(body) }),
    logout: () => request<void>("/organizers/logout", { method: "POST" }),
    me: () => request<Organizer>("/organizers/me"),
  },

  admin: {
    festivals: () => request<Festival[]>("/admin/festivals"),
    createFestival: (body: FestivalCreate, logo: File) => {
      const form = new FormData();
      form.append("name", body.name);
      if (body.code) form.append("code", body.code);
      form.append("start_at", body.start_at);
      form.append("end_at", body.end_at);
      form.append("timezone", body.timezone);
      form.append("logo", logo, logo.name);
      return request<Festival>("/admin/festivals", { method: "POST", body: form });
    },
    uploadLogo: (festivalId: string, logo: File) => {
      const form = new FormData();
      form.append("logo", logo, logo.name);
      return request<Festival>(`/admin/festivals/${festivalId}/logo`, { method: "POST", body: form });
    },
    uploadTrack: (festivalId: string, file: File, title: string) => {
      const form = new FormData();
      form.append("file", file, file.name);
      form.append("title", title);
      return request<TrackOut>(`/admin/festivals/${festivalId}/tracks`, { method: "POST", body: form });
    },
    assets: (festivalId: string) => request<FestivalAssetOut[]>(`/admin/festivals/${festivalId}/assets`),
    uploadAsset: (festivalId: string, file: File, kind: "sticker" | "frame") => {
      const form = new FormData();
      form.append("file", file, file.name);
      form.append("kind", kind);
      return request<FestivalAssetOut>(`/admin/festivals/${festivalId}/assets`, { method: "POST", body: form });
    },
    deleteAsset: (festivalId: string, assetId: string) =>
      request<void>(`/admin/festivals/${festivalId}/assets/${assetId}`, { method: "DELETE" }),
    events: (festivalId: string) => request<FestivalEventOut[]>(`/admin/festivals/${festivalId}/events`),
    createEvent: (festivalId: string, body: FestivalEventIn) =>
      request<FestivalEventOut>(`/admin/festivals/${festivalId}/events`, {
        method: "POST",
        body: JSON.stringify(body),
      }),
    seedSampleEvents: (festivalId: string) =>
      request<FestivalEventOut[]>(`/admin/festivals/${festivalId}/events/sample`, { method: "POST" }),
    deleteEvent: (festivalId: string, eventId: string) =>
      request<void>(`/admin/festivals/${festivalId}/events/${eventId}`, { method: "DELETE" }),
    deleteTrack: (festivalId: string, trackId: string) =>
      request<void>(`/admin/festivals/${festivalId}/tracks/${trackId}`, { method: "DELETE" }),
    recap: (festivalId: string) =>
      request<RenderOut>(`/admin/festivals/${festivalId}/recap`, { method: "POST" }),
    stats: (festivalId: string) => request<StatsOut>(`/admin/festivals/${festivalId}/stats`),
    members: (festivalId: string) => request<Member[]>(`/admin/festivals/${festivalId}/members`),
    setMemberOfficial: (festivalId: string, memberId: string, is_official: boolean) =>
      request<Member>(`/admin/festivals/${festivalId}/members/${memberId}`, {
        method: "PATCH",
        body: JSON.stringify({ is_official }),
      }),
  },
};
