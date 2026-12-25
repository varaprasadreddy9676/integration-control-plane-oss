import type { DragEvent, ReactNode } from 'react';
import { useRef, useState } from 'react';
import './upload.css';

export interface DraggerProps {
  /** Comma-separated extensions and MIME types, as on a file input. */
  accept: string;
  /**
   * Receives the chosen file. The control never sends it anywhere itself, so the
   * result (`false` by convention) is not used.
   */
  beforeUpload: (file: File) => boolean | Promise<boolean>;
  /** There is no file list to show; the caller presents the chosen file. */
  showUploadList: false;
  children: ReactNode;
}

const isAccepted = (file: File, accept: string) =>
  accept
    .split(',')
    .map((rule) => rule.trim().toLowerCase())
    .some((rule) => (rule.startsWith('.') ? file.name.toLowerCase().endsWith(rule) : file.type === rule));

/** A button that opens the file picker and also takes one dropped file. */
const Dragger = ({ accept, beforeUpload, children }: DraggerProps) => {
  const inputRef = useRef<HTMLInputElement>(null);
  const [isDragOver, setIsDragOver] = useState(false);

  const handleDrop = (event: DragEvent) => {
    event.preventDefault();
    setIsDragOver(false);
    const file = Array.from(event.dataTransfer.files).find((dropped) => isAccepted(dropped, accept));
    if (file) void beforeUpload(file);
  };

  return (
    <div
      className="ui-upload"
      data-drag-over={isDragOver}
      onDragOver={(event) => {
        event.preventDefault();
        setIsDragOver(true);
      }}
      onDragLeave={() => setIsDragOver(false)}
      onDrop={handleDrop}
    >
      <input
        ref={inputRef}
        type="file"
        accept={accept}
        hidden
        onChange={(event) => {
          const file = event.target.files?.[0];
          if (file) void beforeUpload(file);
          // Cleared so that choosing the same file again, after fixing it, is noticed.
          event.target.value = '';
        }}
      />
      <button type="button" className="ui-upload-trigger" onClick={() => inputRef.current?.click()}>
        {children}
      </button>
    </div>
  );
};

export const Upload = { Dragger };
