import { AudioLines, Captions } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import type { RoomAudio } from "../../../mcp/agent-control/src/rooms/types";
import { readDictation, transcribe } from "@/lib/chat";
import { roomAudio } from "@/lib/room-request";
import { OfficeDialog } from "./office-forms";
import styles from "./room-message.module.css";

export function RoomAudioButton({ source, audio }: { source: "teams" | "telegram"; audio: RoomAudio }) {
  const [open, setOpen] = useState(false);
  const trigger = useRef<HTMLButtonElement>(null);
  const seconds = audio.duration && Math.round(audio.duration);
  const duration = seconds ? `${Math.floor(seconds / 60)}:${String(seconds % 60).padStart(2, "0")}` : undefined;
  return <>
    <button ref={trigger} className={styles.audioButton} type="button" aria-haspopup="dialog" onClick={() => setOpen(true)}>
      <AudioLines size={15} aria-hidden="true"/><span>{audio.name}</span>{duration && <small>{duration}</small>}
    </button>
    {open && createPortal(<AudioPanel source={source} audio={audio} onClose={() => setOpen(false)}/>,
      trigger.current?.closest(".office-shell") ?? document.body)}
  </>;
}

function AudioPanel({ source, audio, onClose }: { source: "teams" | "telegram"; audio: RoomAudio; onClose: () => void }) {
  const [clip, setClip] = useState<Blob>();
  const [url, setUrl] = useState<string>();
  const [playingError, setPlayingError] = useState("");
  const [transcriptError, setTranscriptError] = useState("");
  const [transcript, setTranscript] = useState<string>();
  const [transcribing, setTranscribing] = useState(false);
  const transcription = useRef<AbortController>(undefined);

  useEffect(() => {
    const request = new AbortController();
    let objectUrl: string | undefined;
    async function load() {
      const original = await roomAudio(source, audio.id, request.signal);
      if (request.signal.aborted) return;
      setClip(original);
      const playable = document.createElement("audio").canPlayType(original.type) ? original
        : await roomAudio(source, audio.id, request.signal, true);
      if (request.signal.aborted) return;
      objectUrl = URL.createObjectURL(playable);
      setUrl(objectUrl);
    }
    void load().catch((error: unknown) => {
      if (!request.signal.aborted) setPlayingError(error instanceof Error ? error.message : "Could not load this audio.");
    });
    return () => {
      request.abort();
      if (objectUrl) URL.revokeObjectURL(objectUrl);
    };
  }, [source, audio.id]);

  useEffect(() => () => transcription.current?.abort(), []);

  async function requestTranscript() {
    if (!clip || transcription.current) return;
    const request = new AbortController();
    transcription.current = request;
    setTranscribing(true);
    setTranscriptError("");
    try {
      const text = await transcribe(clip, request.signal, readDictation());
      if (!request.signal.aborted) setTranscript(text.trim());
    } catch (error) {
      if (!request.signal.aborted) setTranscriptError(error instanceof Error ? error.message : "Could not transcribe this audio.");
    } finally {
      transcription.current = undefined;
      if (!request.signal.aborted) setTranscribing(false);
    }
  }

  return <OfficeDialog className={styles.dialog} title={audio.name} onClose={onClose}>
    <div className={styles.panel}>
      {url && <audio controls preload="metadata" src={url} aria-label={audio.name}
        onError={() => setPlayingError("This player could not decode the audio.")}/>}
      {!url && !playingError && <p role="status">Loading audio…</p>}
      {playingError && <p role="alert">{playingError}</p>}
      {transcript === undefined && <button className="office-btn" type="button" disabled={!clip || transcribing} onClick={() => void requestTranscript()}>
        <Captions size={16} aria-hidden="true"/>{transcribing ? "Transcribing…" : "Transcribe"}
      </button>}
      {transcribing && <span className="sr-only" role="status">Transcribing audio</span>}
      {transcriptError && <p role="alert">{transcriptError}</p>}
      {transcript !== undefined && <div className={styles.transcript} role="region" aria-label="Transcript" tabIndex={0}>
        {transcript || "No speech was detected."}
      </div>}
    </div>
  </OfficeDialog>;
}
