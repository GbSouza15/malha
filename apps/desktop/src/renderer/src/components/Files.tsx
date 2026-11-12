import type { FileRef } from "@malha/engine/types";
import { FileText, FolderOpen, Paperclip, X } from "lucide-react";
import { useEffect, useState, type ClipboardEvent, type DragEvent } from "react";
import { bridge } from "../lib/bridge";
import { t } from "../lib/i18n";
import { formatBytes } from "../lib/transcript";
import { useUi } from "../state/ui";

const errorText = (err: unknown) => (err instanceof Error ? err.message.replace(/^Error invoking remote method '[^']+': (Error: )?/, "") : String(err));
const fail = (err: unknown) => useUi.getState().notify({ kind: "error", text: errorText(err) });

// Prévias ficam em memória: a mesma imagem aparece no bloco, no leitor e no chat.
const previews = new Map<string, Promise<string | null>>();
function usePreview(file: FileRef): string | null {
  const [url, setUrl] = useState<string | null>(null);
  useEffect(() => {
    if (file.kind !== "image") return;
    let alive = true;
    let p = previews.get(file.path);
    if (!p) {
      p = bridge.files.preview(file.path).catch(() => null);
      previews.set(file.path, p);
    }
    void p.then((u) => alive && setUrl(u));
    return () => {
      alive = false;
    };
  }, [file.path, file.kind]);
  return url;
}

const open = (f: FileRef) => void bridge.files.open(f.path).catch(fail);
const reveal = (f: FileRef) => void bridge.files.reveal(f.path).catch(fail);

function FileCard({ file, compact }: { file: FileRef; compact?: boolean }) {
  const url = usePreview(file);
  return (
    <div className={`file-card${url ? " has-image" : ""}${compact ? " is-compact" : ""}`}>
      <button className="file-open" onClick={() => open(file)} title={t("Abrir {path}", { path: file.path })}>
        {url ? <img src={url} alt={file.name} draggable={false} /> : <FileText size={compact ? 14 : 18} aria-hidden />}
        <span className="file-name">{file.name}</span>
        {!compact && file.size !== undefined && <span className="file-size">{formatBytes(file.size)}</span>}
      </button>
      {!compact && (
        <button className="icon-btn file-reveal" onClick={() => reveal(file)} title={t("Mostrar na pasta")} aria-label={t("Mostrar {name} na pasta", { name: file.name })}>
          <FolderOpen size={13} />
        </button>
      )}
    </div>
  );
}

/** Arquivos e imagens que vieram ou saíram de uma etapa. */
export function FileList({ files, compact }: { files: FileRef[]; compact?: boolean }) {
  if (files.length === 0) return null;
  return (
    <div className={`file-list${compact ? " is-compact" : ""}`}>
      {files.map((f) => (
        <FileCard key={f.path} file={f} compact={compact} />
      ))}
    </div>
  );
}

/** Anexos de um pedido que ainda vai sair: dá para tirar. */
export function AttachmentChips({ files, onRemove }: { files: FileRef[]; onRemove(path: string): void }) {
  if (files.length === 0) return null;
  return (
    <div className="attach-chips">
      {files.map((f) => (
        <span key={f.path} className="attach-chip" title={f.path}>
          <AttachThumb file={f} />
          <span className="attach-name">{f.name}</span>
          <button type="button" className="icon-btn" onClick={() => onRemove(f.path)} aria-label={t("Tirar {name}", { name: f.name })}>
            <X size={12} />
          </button>
        </span>
      ))}
    </div>
  );
}

function AttachThumb({ file }: { file: FileRef }) {
  const url = usePreview(file);
  return url ? <img src={url} alt="" /> : <FileText size={13} aria-hidden />;
}

/** Anexar por botão, colando (Ctrl+V) ou soltando arquivos. */
export function useAttachments() {
  const [files, setFiles] = useState<FileRef[]>([]);
  const [dragging, setDragging] = useState(false);
  const add = (more: FileRef[]) => setFiles((cur) => [...cur, ...more.filter((m) => !cur.some((c) => c.path === m.path))].slice(0, 20));
  const fromFiles = async (list: File[]) => {
    const out: FileRef[] = [];
    for (const f of list) {
      const path = bridge.files.pathOf(f);
      if (path) out.push(...(await bridge.files.fromPaths([path])));
      else out.push(await bridge.files.fromData(f.name || `imagem-colada.${(f.type.split("/")[1] ?? "png").replace("jpeg", "jpg")}`, new Uint8Array(await f.arrayBuffer())));
    }
    add(out);
  };
  return {
    files,
    dragging,
    clear: () => setFiles([]),
    remove: (path: string) => setFiles((cur) => cur.filter((f) => f.path !== path)),
    pick: () =>
      void bridge.files
        .pick()
        .then(add)
        .catch(fail),
    /** Ctrl+V com imagem ou arquivo copiado; texto colado segue normal. */
    onPaste: (e: ClipboardEvent) => {
      const list = [...e.clipboardData.files];
      if (list.length === 0) return;
      e.preventDefault();
      void fromFiles(list).catch(fail);
    },
    dropProps: {
      onDragOver: (e: DragEvent) => {
        if (![...e.dataTransfer.types].includes("Files")) return;
        e.preventDefault();
        setDragging(true);
      },
      onDragLeave: (e: DragEvent) => {
        if (!(e.currentTarget as HTMLElement).contains(e.relatedTarget as Node)) setDragging(false);
      },
      onDrop: (e: DragEvent) => {
        const list = [...e.dataTransfer.files];
        setDragging(false);
        if (list.length === 0) return;
        e.preventDefault();
        void fromFiles(list).catch(fail);
      },
    },
  };
}

export function AttachButton({ onClick, label = t("Anexar") }: { onClick(): void; label?: string }) {
  return (
    <button type="button" onClick={onClick} title={t("Anexar arquivos ou imagens (também dá para colar com Ctrl+V ou soltar aqui)")}>
      <Paperclip size={14} aria-hidden /> {label}
    </button>
  );
}
