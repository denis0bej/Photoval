// MIRROR of backend/app/schemas.py — change both in the same PR.

export type Phase = "pre" | "during" | "post";
export type RenderKind = "story" | "hype" | "recap" | "collage";

export interface Festival {
  id: string;
  name: string;
  code: string;
  start_at: string;
  end_at: string;
  timezone: string;
  logo_url: string | null;
}

export interface Member {
  id: string;
  nickname: string;
}

export interface JoinOut {
  token: string;
  member: Member;
  festival: Festival;
}

export interface FaceOut {
  id: string;
  bbox: [number, number, number, number]; // normalized x1,y1,x2,y2
  frame_ts: number | null;
  tagged_member: Member | null;
}

export interface MediaOut {
  id: string;
  kind: "photo" | "video";
  status: string;
  phase: Phase | null;
  is_private: boolean;
  is_mine: boolean;
  is_favorited: boolean;
  uploader: Member;
  taken_at: string | null;
  w: number | null;
  h: number | null;
  duration: number | null;
  score: number | null;
  thumb_url: string | null;
  large_url: string | null;
  video_url: string | null;
}

export interface MediaDetail extends MediaOut {
  faces: FaceOut[];
}

export interface MediaPage {
  items: MediaOut[];
  next_cursor: string | null;
}

export interface UploadOut {
  items: MediaOut[];
  rejected: string[];
}

export interface FaceMatch {
  media: MediaOut;
  similarity: number;
  face_id: string;
}

export interface FaceSearchOut {
  faces_in_selfie: number;
  matches: FaceMatch[];
  /** Returned only when return_profile=true so the client can store it locally on-device. */
  face_vectors?: number[][] | null;
}

export interface FaceVectorSearchIn {
  vectors: number[][];
  consent: boolean;
}

export type ProbeTarget = "center" | "side_any" | "side_pos" | "side_neg";

export interface FaceProbeOut {
  ok: boolean;
  status: "no_face" | "too_far" | "off_center" | "adjust" | "captured";
  message: string;
  yaw?: number | null;
  side?: "pos" | "neg" | null;
  vector?: number[] | null;
}

export interface HideMeOut {
  hidden_faces: number;
}

export interface RenderOut {
  id: string;
  kind: RenderKind;
  status: "pending" | "running" | "done" | "failed";
  progress: number;
  url: string | null;
  error: string | null;
  created_at: string;
}

export interface FestivalCreate {
  name: string;
  code?: string;
  start_at: string;
  end_at: string;
  timezone: string;
}

export interface TrackOut {
  id: string;
  title: string;
  status: string;
  bpm: number | null;
  duration: number | null;
}

export interface StatsOut {
  members: number;
  media: number;
  media_ready: number;
  faces: number;
  by_phase: Record<string, number>;
  tracks: TrackOut[];
  recaps: RenderOut[];
}
