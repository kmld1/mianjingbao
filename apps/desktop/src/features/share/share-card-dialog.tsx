import { useEffect, useRef, useState } from "react";
import { Button } from "@/components/ui/button";
import { Dialog } from "@/components/ui/dialog";
import { useI18n } from "@/i18n";
import { drawShareCard, shareFileName, type ShareCardData } from "./share-card";

export function ShareCardDialog({
  open,
  onClose,
  data,
}: {
  open: boolean;
  onClose: () => void;
  data: ShareCardData;
}) {
  const { t } = useI18n();
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const [error, setError] = useState<string | null>(null);
  const [copied, setCopied] = useState(false);

  useEffect(() => {
    if (!open || !canvasRef.current) return;
    if (!drawShareCard(canvasRef.current, data)) {
      setError(t("shareCard.canvasUnavailable"));
    }
  }, [open, data, t]);

  const blobOf = (): Promise<Blob | null> =>
    new Promise((resolve) => {
      canvasRef.current?.toBlob((blob) => resolve(blob), "image/png");
    });

  const save = async () => {
    const blob = await blobOf();
    if (!blob) {
      setError(t("shareCard.exportFailed"));
      return;
    }
    const url = URL.createObjectURL(blob);
    const anchor = document.createElement("a");
    anchor.href = url;
    anchor.download = shareFileName();
    anchor.click();
    window.setTimeout(() => URL.revokeObjectURL(url), 10_000);
  };

  const copy = async () => {
    try {
      const blob = await blobOf();
      if (!blob || !navigator.clipboard?.write || typeof ClipboardItem === "undefined") {
        throw new Error("clipboard unavailable");
      }
      await navigator.clipboard.write([new ClipboardItem({ "image/png": blob })]);
      setCopied(true);
      setError(null);
    } catch {
      setError(t("shareCard.copyFailed"));
    }
  };

  return (
    <Dialog
      open={open}
      onClose={onClose}
      title={t("shareCard.title")}
      description={t("shareCard.description")}
      footer={
        <>
          <Button variant="secondary" onClick={onClose}>
            {t("common.cancel")}
          </Button>
          <Button variant="secondary" onClick={() => void copy()}>
            {copied ? t("shareCard.copied") : t("shareCard.copy")}
          </Button>
          <Button variant="primary" onClick={() => void save()}>
            {t("shareCard.save")}
          </Button>
        </>
      }
    >
      <canvas
        ref={canvasRef}
        className="mjb-share-canvas"
        role="img"
        aria-label={t("shareCard.previewLabel")}
      />
      {error && <p className="mjb-note" data-tone="danger" role="alert">{error}</p>}
    </Dialog>
  );
}