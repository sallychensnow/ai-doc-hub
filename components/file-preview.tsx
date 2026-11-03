"use client"

import { useEffect, useState } from "react"

const IMAGE_EXT = [".png", ".jpg", ".jpeg", ".gif", ".bmp", ".webp"]

function extOf(name: string) {
  const i = name.lastIndexOf(".")
  return i >= 0 ? name.slice(i).toLowerCase() : ""
}

/** Local, in-browser preview of the selected file (no round-trip to Snowflake). */
export function FilePreview({ file, className = "" }: { file: File; className?: string }) {
  const ext = extOf(file.name)
  const [url, setUrl] = useState<string | null>(null)
  const [text, setText] = useState<string | null>(null)
  const [imgFailed, setImgFailed] = useState(false)

  useEffect(() => {
    setImgFailed(false)
    setText(null)
    if (ext === ".txt") {
      file.text().then(setText).catch(() => setText(""))
      setUrl(null)
      return
    }
    const u = URL.createObjectURL(file)
    setUrl(u)
    return () => URL.revokeObjectURL(u)
  }, [file, ext])

  const box = `rounded-md bg-muted overflow-auto ${className}`

  if (ext === ".txt") {
    return <pre className={`${box} text-xs leading-relaxed whitespace-pre-wrap p-3 font-mono`}>{text ?? "Loading…"}</pre>
  }
  if (!url) return <div className={box} />

  if (IMAGE_EXT.includes(ext) && !imgFailed) {
    return (
      <div className={`${box} flex items-start justify-center p-2`}>
        {/* eslint-disable-next-line @next/next/no-img-element */}
        <img src={url} alt={file.name} className="max-w-full h-auto" onError={() => setImgFailed(true)} />
      </div>
    )
  }
  if (ext === ".pdf") {
    return <iframe src={url} title={file.name} className={`${box} w-full border-0 bg-white`} />
  }

  // TIFF, DOCX, PPTX, DOC… browsers can't render these natively
  return (
    <div className={`${box} flex flex-col items-center justify-center text-center p-6 gap-2`}>
      <div className="w-10 h-12 rounded-sm border-2 border-muted-foreground/40 flex items-end justify-center pb-1 text-[9px] font-semibold text-muted-foreground">{ext.replace(".", "").toUpperCase()}</div>
      <p className="text-sm font-medium break-all">{file.name}</p>
      <p className="text-xs text-muted-foreground">
        Preview not available for {ext.replace(".", "").toUpperCase() || "this"} files in the browser.
      </p>
      <a href={url} download={file.name} className="text-xs underline text-primary">Open locally</a>
    </div>
  )
}
