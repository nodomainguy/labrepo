import React, { useState, useEffect, useRef } from 'react';
import styles from './DocumentIsland.module.css';

const PDFJS_VERSION = '3.11.174';
const PDFJS_SCRIPT_URL = `https://cdnjs.cloudflare.com/ajax/libs/pdf.js/${PDFJS_VERSION}/pdf.min.js`;
const PDFJS_WORKER_URL = `https://cdnjs.cloudflare.com/ajax/libs/pdf.js/${PDFJS_VERSION}/pdf.worker.min.js`;

let pdfJsLoadPromise: Promise<any> | null = null;
let pdfWorkerBlobUrl: string | null = null;

async function loadPdfJs(): Promise<any> {
  if ((window as any).pdfjsLib) {
    return (window as any).pdfjsLib;
  }
  if (!pdfJsLoadPromise) {
    pdfJsLoadPromise = new Promise((resolve, reject) => {
      const script = document.createElement('script');
      script.src = PDFJS_SCRIPT_URL;
      script.async = true;
      const timeoutId = setTimeout(() => {
        pdfJsLoadPromise = null;
        reject(new Error('PDF viewer load timed out'));
      }, 8000);
      script.onload = async () => {
        clearTimeout(timeoutId);
        const lib = (window as any).pdfjsLib;
        if (!lib) {
          reject(new Error('PDF.js failed to initialize'));
          return;
        }
        try {
          if (!pdfWorkerBlobUrl) {
            const workerRes = await fetch(PDFJS_WORKER_URL);
            if (workerRes.ok) {
              const workerCode = await workerRes.text();
              pdfWorkerBlobUrl = URL.createObjectURL(
                new Blob([workerCode], { type: 'application/javascript' })
              );
            }
          }
          if (pdfWorkerBlobUrl) {
            lib.GlobalWorkerOptions.workerSrc = pdfWorkerBlobUrl;
          }
        } catch {
          // PDF.js falls back to main-thread execution if worker setup fails
        }
        resolve(lib);
      };
      script.onerror = () => {
        clearTimeout(timeoutId);
        pdfJsLoadPromise = null;
        reject(new Error('Failed to load PDF viewer script'));
      };
      document.head.appendChild(script);
    });
  }
  return pdfJsLoadPromise;
}

interface PdfPageCanvasProps {
  pdfDoc: any;
  pageNumber: number;
}

function PdfPageCanvas({ pdfDoc, pageNumber }: PdfPageCanvasProps) {
  const canvasRef = useRef<HTMLCanvasElement | null>(null);

  useEffect(() => {
    let cancelled = false;
    let renderTask: any = null;

    async function renderPage() {
      const canvas = canvasRef.current;
      if (!canvas || !pdfDoc) return;
      const page = await pdfDoc.getPage(pageNumber);
      if (cancelled) return;

      // Render at high resolution so CSS width: 100% stays crisp on mobile & HiDPI displays
      const dpr = Math.min(window.devicePixelRatio || 1, 2);
      const baseViewport = page.getViewport({ scale: 1 });
      const targetPixelWidth = Math.max(900, Math.round(baseViewport.width * 1.5)) * dpr;
      const scale = targetPixelWidth / baseViewport.width;
      const viewport = page.getViewport({ scale });

      canvas.width = Math.floor(viewport.width);
      canvas.height = Math.floor(viewport.height);

      const ctx = canvas.getContext('2d');
      if (!ctx) return;

      renderTask = page.render({ canvasContext: ctx, viewport });
      await renderTask.promise;
    }

    renderPage().catch(() => {
      // Ignore cancellation errors on unmount or rapid file switching
    });

    return () => {
      cancelled = true;
      if (renderTask && typeof renderTask.cancel === 'function') {
        renderTask.cancel();
      }
    };
  }, [pdfDoc, pageNumber]);

  return (
    <div className={styles.pdfPageCard}>
      <canvas ref={canvasRef} className={styles.pdfCanvas} />
      <div className={styles.pdfPageBadge}>
        Page {pageNumber} / {pdfDoc.numPages}
      </div>
    </div>
  );
}

export function DocumentIsland() {
  const [objectUrl, setObjectUrl] = useState<string | null>(null);
  const [extension, setExtension] = useState<string | null>(null);

  const [html, setHtml] = useState<string | null>(null);
  const [pdfDoc, setPdfDoc] = useState<any>(null);
  const [pdfFallback, setPdfFallback] = useState(false);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [zoom, setZoom] = useState(1);

  useEffect(() => {
    const handlePreview = (e: Event) => {
      const customEvent = e as CustomEvent;
      setHtml(null);
      setPdfDoc(null);
      setPdfFallback(false);
      setError(null);
      setZoom(1);
      setObjectUrl(customEvent.detail.objectUrl);
      setExtension(customEvent.detail.extension);
    };

    const handleClear = () => {
      setObjectUrl(null);
      setExtension(null);
      setHtml(null);
      setPdfDoc(null);
      setPdfFallback(false);
      setError(null);
      setZoom(1);
    };

    window.addEventListener('preview-document', handlePreview);
    window.addEventListener('clear-document', handleClear);

    return () => {
      window.removeEventListener('preview-document', handlePreview);
      window.removeEventListener('clear-document', handleClear);
    };
  }, []);

  useEffect(() => {
    let isMounted = true;
    let loadedPdf: any = null;

    async function loadContent() {
      try {
        setLoading(true);
        setError(null);
        setPdfFallback(false);

        const response = await fetch(objectUrl!);
        const arrayBuffer = await response.arrayBuffer();

        if (extension === 'pdf') {
          try {
            const pdfjsLib = await loadPdfJs();
            const doc = await pdfjsLib.getDocument({ data: new Uint8Array(arrayBuffer) }).promise;
            loadedPdf = doc;
            if (isMounted) {
              setPdfDoc(doc);
              setLoading(false);
            } else {
              doc.destroy?.();
            }
          } catch {
            if (isMounted) {
              setPdfFallback(true);
              setLoading(false);
            }
          }
        } else if (extension === 'docx') {
          const mammoth = await import('mammoth');
          const result = await mammoth.convertToHtml({ arrayBuffer });
          if (isMounted) {
            setHtml(result.value);
            setLoading(false);
          }
        } else if (extension === 'xlsx' || extension === 'xls' || extension === 'csv') {
          const xlsx = await import('xlsx');
          const workbook = xlsx.read(arrayBuffer, { type: 'array' });
          const firstSheetName = workbook.SheetNames[0];
          const worksheet = workbook.Sheets[firstSheetName];
          const htmlString = xlsx.utils.sheet_to_html(worksheet);

          if (isMounted) {
            // Basic cleanup of SheetJS generated HTML
            const cleanedHtml = htmlString.replace(/<table/g, '<table class="xlsx-table"');
            setHtml(cleanedHtml);
            setLoading(false);
          }
        } else {
          throw new Error('Unsupported document format');
        }
      } catch (err: any) {
        if (isMounted) {
          setError(err.message || 'Failed to render document');
          setLoading(false);
        }
      }
    }

    if (objectUrl && (extension === 'pdf' || extension === 'docx' || extension === 'xlsx' || extension === 'xls' || extension === 'csv')) {
      loadContent();
    }

    return () => {
      isMounted = false;
      if (loadedPdf && typeof loadedPdf.destroy === 'function') {
        loadedPdf.destroy();
      }
    };
  }, [objectUrl, extension]);

  if (!objectUrl) return null;

  if (loading) {
    return (
      <div className="empty-state" style={{ height: '100%', display: 'flex', alignItems: 'center', justifyContent: 'center' }}>
        <div className="spinner"></div>
      </div>
    );
  }

  if (error) {
    return (
      <div className="empty-state" style={{ height: '100%', display: 'flex', alignItems: 'center', justifyContent: 'center' }}>
        <p style={{ color: 'var(--color-danger)' }}>{error}</p>
      </div>
    );
  }

  if (extension === 'pdf' && pdfFallback) {
    return (
      <iframe
        src={`${objectUrl}#view=FitH`}
        title="PDF Preview"
        style={{ display: 'block', width: '100%', height: '100%', border: 'none' }}
      />
    );
  }

  const resetZoom = () => {
    setZoom(1);
  };

  const pageNumbers = pdfDoc ? Array.from({ length: pdfDoc.numPages }, (_, idx) => idx + 1) : [];

  return (
    <div className={styles.documentShell}>
      <div className={styles.documentContainer}>
        <div className={styles.paperWrapper}>
          {extension === 'pdf' && pdfDoc ? (
            <div
              className={styles.pdfStack}
              style={{
                width: `${Math.round(zoom * 100)}%`,
                maxWidth: zoom <= 1 ? '850px' : 'none',
              }}
            >
              {pageNumbers.map((pageNumber) => (
                <PdfPageCanvas key={pageNumber} pdfDoc={pdfDoc} pageNumber={pageNumber} />
              ))}
            </div>
          ) : (
            <div
              className={extension === 'docx' ? styles.documentPaper : styles.spreadsheetPaper}
              style={{
                zoom: zoom,
                transition: 'zoom 0.2s ease'
              }}
              dangerouslySetInnerHTML={{ __html: html || '' }}
            />
          )}
        </div>
      </div>
      <div className={styles.zoomControls}>
        <button onClick={() => setZoom(z => Math.max(0.5, Number((z - 0.1).toFixed(2))))} className="btn btn--secondary-pill btn--icon btn--sm" aria-label="Zoom Out" title="Zoom Out">
          <i className="bi bi-dash"></i>
        </button>
        <span className={styles.zoomLevel}>{Math.round(zoom * 100)}%</span>
        <button onClick={() => setZoom(z => Math.min(3, Number((z + 0.1).toFixed(2))))} className="btn btn--secondary-pill btn--icon btn--sm" aria-label="Zoom In" title="Zoom In">
          <i className="bi bi-plus"></i>
        </button>
        <button onClick={resetZoom} className="btn btn--ghost btn--icon btn--sm" aria-label="Reset Zoom" title="Reset Zoom">
          <i className="bi bi-arrow-counterclockwise"></i>
        </button>
      </div>
    </div>
  );
}
