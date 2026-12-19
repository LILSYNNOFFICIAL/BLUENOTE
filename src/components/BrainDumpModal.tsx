import React, { useState, useRef } from 'react';
import {
  Sparkles,
  Mic,
  MicOff,
  Upload,
  Check,
  X,
  AlertTriangle,
  FileText,
  CheckSquare,
  Calendar,
  UserPlus,
  ShoppingBag,
  Bell,
  Link2,
  FolderKanban,
  Camera,
  Loader2,
  Trash2,
} from 'lucide-react';
import {
  BrainDumpExtractedItem,
  containsSensitivePassword,
  performOCRAndExtract,
  processBrainDumpInput,
  transcribeAudioWithGemini,
} from '../services/aiService';
import { EntityType, PriorityLevel, WorkspaceState } from '../types/bluenote';

interface BrainDumpModalProps {
  isOpen: boolean;
  initialTab?: 'brain-dump' | 'ocr-scanner';
  workspace: WorkspaceState;
  onClose: () => void;
  onCommitItems: (
    items: BrainDumpExtractedItem[],
    ocrFileRecord?: {
      filename: string;
      category: 'Receipt' | 'Business Card' | 'Handwritten Note' | 'Whiteboard' | 'Document';
      ocrText: string;
      summary: string;
      dataUrl?: string;
      mimeType?: string;
      sizeBytes?: number;
    }
  ) => void;
}

export const BrainDumpModal: React.FC<BrainDumpModalProps> = ({
  isOpen,
  initialTab = 'brain-dump',
  workspace,
  onClose,
  onCommitItems,
}) => {
  const [activeTab, setActiveTab] = useState<'brain-dump' | 'ocr-scanner'>(initialTab);
  const [rawInput, setRawInput] = useState('');
  const [isRecording, setIsRecording] = useState(false);
  const [isProcessing, setIsProcessing] = useState(false);
  const [captureMessage, setCaptureMessage] = useState('');
  const [captureError, setCaptureError] = useState('');
  const [extractedItems, setExtractedItems] = useState<BrainDumpExtractedItem[]>([]);
  const [ocrPreview, setOcrPreview] = useState<{
    filename: string;
    category: 'Receipt' | 'Business Card' | 'Handwritten Note' | 'Whiteboard' | 'Document';
    ocrText: string;
    summary: string;
    dataUrl?: string;
    mimeType?: string;
    sizeBytes?: number;
  } | null>(null);

  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const cameraInputRef = useRef<HTMLInputElement | null>(null);
  const mediaRecorderRef = useRef<MediaRecorder | null>(null);
  const audioChunksRef = useRef<Blob[]>([]);

  if (!isOpen) return null;

  const passwordWarning = containsSensitivePassword(rawInput);

  const toggleVoiceRecording = async () => {
    if (isRecording) {
      if (mediaRecorderRef.current && mediaRecorderRef.current.state !== 'inactive') {
        mediaRecorderRef.current.stop();
      }
      setIsRecording(false);
      setCaptureMessage('Recording stopped. Transcribing your audio…');
      return;
    }

    setCaptureError('');
    setCaptureMessage('');
    if (!navigator.mediaDevices?.getUserMedia || typeof MediaRecorder === 'undefined') {
      setCaptureError('Microphone recording is not available in this browser or context. Open BlueNote over HTTPS and try a supported browser.');
      return;
    }

    try {
      const stream = await navigator.mediaDevices.getUserMedia({ audio: true });
      const recorder = new MediaRecorder(stream);
      audioChunksRef.current = [];
      recorder.ondataavailable = (event) => {
        if (event.data.size > 0) audioChunksRef.current.push(event.data);
      };
      recorder.onerror = () => {
        stream.getTracks().forEach((track) => track.stop());
        setIsRecording(false);
        setIsProcessing(false);
        setCaptureError('The microphone recording failed. Please check microphone access and try again.');
      };
      recorder.onstop = async () => {
        stream.getTracks().forEach((track) => track.stop());
        const blob = new Blob(audioChunksRef.current, { type: recorder.mimeType || 'audio/webm' });
        setIsRecording(false);
        if (!blob.size) {
          setCaptureError('No audio was captured. Please try recording again.');
          setCaptureMessage('');
          return;
        }
        setIsProcessing(true);
        setCaptureMessage('Transcribing your recording…');
        try {
          const dataUrl = await new Promise<string>((resolve, reject) => {
            const reader = new FileReader();
            reader.onload = () => resolve(String(reader.result || ''));
            reader.onerror = () => reject(new Error('Could not read the recorded audio.'));
            reader.readAsDataURL(blob);
          });
          const base64 = dataUrl.includes(',') ? dataUrl.split(',')[1] : dataUrl;
          const result = await transcribeAudioWithGemini(base64, blob.type || 'audio/webm');
          const transcript = result.transcript.trim();
          if (!transcript) throw new Error('No speech was recognized. Please try again.');
          setRawInput((previous) => (previous ? `${previous} ${transcript}` : transcript));
          setCaptureMessage('Dictation transcribed. Review the text before organizing it.');
          setCaptureError('');
        } catch (error) {
          setCaptureMessage('');
          setCaptureError(error instanceof Error ? error.message : 'Dictation failed. Please try again.');
        } finally {
          setIsProcessing(false);
        }
      };
      mediaRecorderRef.current = recorder;
      recorder.start();
      setIsRecording(true);
      setCaptureMessage('Microphone is active. Speak now, then press Stop.');
    } catch (error) {
      setIsRecording(false);
      const name = error instanceof DOMException ? error.name : '';
      if (name === 'NotAllowedError' || name === 'PermissionDeniedError') {
        setCaptureError('Microphone permission was denied. Allow microphone access for BlueNote in your browser or device settings, then try again.');
      } else if (name === 'NotFoundError' || name === 'DevicesNotFoundError') {
        setCaptureError('No microphone was found. Connect or enable a microphone and try again.');
      } else {
        setCaptureError(error instanceof Error ? error.message : 'BlueNote could not start the microphone. Check permissions and try again.');
      }
    }
  };

  const handleAnalyzeBrainDump = async () => {
    if (!rawInput.trim()) return;
    setIsProcessing(true);
    try {
      const results = await processBrainDumpInput(rawInput, workspace);
      setExtractedItems(results);
    } finally {
      setIsProcessing(false);
    }
  };

  const handleFileUpload = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file) return;
    setCaptureError('');
    setCaptureMessage('');
    if (!file.type.startsWith('image/')) {
      setCaptureError('Please choose an image for OCR. Camera capture and image uploads are supported.');
      return;
    }

    setIsProcessing(true);
    setCaptureMessage(`Imported "${file.name}". Extracting text…`);
    try {
      const dataUrl = await new Promise<string>((resolve, reject) => {
        const reader = new FileReader();
        reader.onload = () => resolve(String(reader.result || ''));
        reader.onerror = () => reject(new Error('BlueNote could not read this image. Please choose it again.'));
        reader.readAsDataURL(file);
      });
      const result = await performOCRAndExtract(file.name, rawInput, dataUrl, workspace);
      if (!result.ocrText.trim()) {
        throw new Error('No readable text was found. Try a clearer, well-lit photo or retake the picture.');
      }
      setOcrPreview({
        filename: file.name,
        category: result.documentCategory,
        ocrText: result.ocrText,
        summary: result.summary,
        dataUrl,
        mimeType: file.type,
        sizeBytes: file.size,
      });
      setExtractedItems(result.extractedItems);
      setCaptureMessage(`Image imported successfully. Extracted ${result.ocrText.trim().split(/\\s+/).length} words. Review the text below before saving.`);
    } catch (error) {
      setOcrPreview(null);
      setExtractedItems([]);
      setCaptureMessage('');
      setCaptureError(error instanceof Error ? error.message : 'OCR could not read this image. Please try another photo.');
    } finally {
      setIsProcessing(false);
    }
  };

  const updateItemField = <K extends keyof BrainDumpExtractedItem>(
    id: string,
    field: K,
    value: BrainDumpExtractedItem[K]
  ) => {
    setExtractedItems((prev) =>
      prev.map((item) => (item.id === id ? { ...item, [field]: value } : item))
    );
  };

  const handleSaveSelected = () => {
    const selected = extractedItems.filter((i) => i.selected);
    if (!selected.length && !ocrPreview) return;
    onCommitItems(selected, ocrPreview || undefined);
    setRawInput('');
    setExtractedItems([]);
    setOcrPreview(null);
    onClose();
  };

  const getCategoryIcon = (cat: EntityType) => {
    switch (cat) {
      case 'task':
        return <CheckSquare className="w-4 h-4 text-blue-600" />;
      case 'reminder':
        return <Bell className="w-4 h-4 text-amber-600" />;
      case 'event':
        return <Calendar className="w-4 h-4 text-indigo-600" />;
      case 'contact':
        return <UserPlus className="w-4 h-4 text-emerald-600" />;
      case 'shopping':
        return <ShoppingBag className="w-4 h-4 text-teal-600" />;
      case 'link':
        return <Link2 className="w-4 h-4 text-sky-600" />;
      case 'project':
        return <FolderKanban className="w-4 h-4 text-violet-600" />;
      default:
        return <FileText className="w-4 h-4 text-slate-600" />;
    }
  };

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/50 backdrop-blur-xs p-4 overflow-y-auto">
      <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-2xl shadow-2xl w-full max-w-3xl overflow-hidden my-8">
        {/* Header */}
        <div className="flex items-center justify-between px-6 py-4 bg-gradient-to-r from-blue-600 to-indigo-600 text-white">
          <div className="flex items-center gap-3">
            <div className="p-2 bg-white/15 rounded-xl">
              <Sparkles className="w-5 h-5" />
            </div>
            <div>
              <h2 className="text-lg font-bold">BlueNote AI Capture & Brain Dump</h2>
              <p className="text-xs text-blue-100">
                Tell me everything on your mind or upload a photo—I’ll organize it automatically.
              </p>
            </div>
          </div>
          <button
            onClick={onClose}
            className="p-1.5 rounded-lg hover:bg-white/15 transition-colors"
            aria-label="Close modal"
          >
            <X className="w-5 h-5" />
          </button>
        </div>

        {/* Mode Switcher */}
        <div className="flex border-b border-slate-200 dark:border-slate-800 bg-slate-50 dark:bg-slate-800/50 px-6 pt-3 gap-4">
          <button
            onClick={() => setActiveTab('brain-dump')}
            className={`pb-3 text-sm font-semibold border-b-2 transition-colors flex items-center gap-2 ${
              activeTab === 'brain-dump'
                ? 'border-blue-600 text-blue-600'
                : 'border-transparent text-slate-500 hover:text-slate-800 dark:hover:text-slate-200'
            }`}
          >
            <Sparkles className="w-4 h-4" />
            Brain Dump & Voice Capture
          </button>
          <button
            onClick={() => setActiveTab('ocr-scanner')}
            className={`pb-3 text-sm font-semibold border-b-2 transition-colors flex items-center gap-2 ${
              activeTab === 'ocr-scanner'
                ? 'border-blue-600 text-blue-600'
                : 'border-transparent text-slate-500 hover:text-slate-800 dark:hover:text-slate-200'
            }`}
          >
            <Camera className="w-4 h-4" />
            OCR Scanner (Handwriting, Business Cards & Receipts)
          </button>
        </div>

        <div className="p-6 max-h-[75vh] overflow-y-auto space-y-5">
          {activeTab === 'brain-dump' ? (
            <div className="space-y-4">
              <div className="flex items-center justify-between">
                <label className="text-sm font-semibold text-slate-700 dark:text-slate-200">
                  Type or speak naturally — no special commands needed
                </label>
                <button
                  type="button"
                  onClick={toggleVoiceRecording}
                  className={`inline-flex items-center gap-2 px-3.5 py-1.5 rounded-xl text-xs font-semibold transition-all ${
                    isRecording
                      ? 'bg-red-600 text-white animate-pulse'
                      : 'bg-blue-50 text-blue-700 hover:bg-blue-100 dark:bg-blue-950 dark:text-blue-300'
                  }`}
                >
                  {isRecording ? <MicOff className="w-3.5 h-3.5" /> : <Mic className="w-3.5 h-3.5" />}
                  {isRecording ? 'Listening... Click to Stop' : 'Dictate with Voice'}
                </button>
              </div>

              {captureMessage && activeTab === 'brain-dump' && <div role="status" aria-live="polite" className="rounded-xl border border-blue-200 bg-blue-50 p-3 text-xs text-blue-800 dark:border-blue-900 dark:bg-blue-950/40 dark:text-blue-200">{captureMessage}</div>}
              {captureError && activeTab === 'brain-dump' && <div role="alert" className="rounded-xl border border-red-200 bg-red-50 p-3 text-xs text-red-800 dark:border-red-900 dark:bg-red-950/30 dark:text-red-200">{captureError}</div>}
              <textarea
                value={rawInput}
                onChange={(e) => setRawInput(e.target.value)}
                rows={4}
                placeholder="Type or dictate tasks, shopping items, reminders, contacts, calendar events, or notes in one continuous paragraph..."
                className="w-full rounded-xl border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-800 p-4 text-sm text-slate-900 dark:text-slate-100 focus:bg-white focus:outline-none focus:ring-2 focus:ring-blue-600"
              />

              {/* Password plain-text warning (Part 2 requirement) */}
              {passwordWarning && (
                <div className="flex items-start gap-3 p-3.5 rounded-xl bg-amber-50 border border-amber-200 text-amber-900 text-xs">
                  <AlertTriangle className="w-4 h-4 text-amber-600 shrink-0 mt-0.5" />
                  <div>
                    <span className="font-semibold">Security Warning:</span> It looks like your text may contain a sensitive password or PIN. For your security, BlueNote recommends never storing plain-text passwords in notes or tasks.
                  </div>
                </div>
              )}

              <div className="flex justify-end">
                <button
                  type="button"
                  disabled={!rawInput.trim() || isProcessing}
                  onClick={handleAnalyzeBrainDump}
                  className="inline-flex items-center gap-2 px-5 py-2.5 rounded-xl bg-blue-600 hover:bg-blue-700 disabled:opacity-50 text-white text-sm font-semibold shadow-sm transition-colors"
                >
                  {isProcessing ? (
                    <>
                      <Loader2 className="w-4 h-4 animate-spin" />
                      AI Separating & Organizing...
                    </>
                  ) : (
                    <>
                      <Sparkles className="w-4 h-4" />
                      Organize with AI
                    </>
                  )}
                </button>
              </div>
            </div>
          ) : (
            <div className="space-y-4">
              <div className="border-2 border-dashed border-slate-200 dark:border-slate-700 rounded-2xl p-6 text-center bg-slate-50/60 dark:bg-slate-800/40">
                <input ref={fileInputRef} type="file" accept="image/*" onChange={handleFileUpload} className="hidden" />
                <input ref={cameraInputRef} type="file" accept="image/*" capture="environment" onChange={handleFileUpload} className="hidden" />
                <Upload className="w-8 h-8 text-blue-600 mx-auto mb-2" />
                <h3 className="text-sm font-semibold text-slate-800 dark:text-slate-100">
                  Upload Photo, Handwritten Note, Business Card, Whiteboard, or Receipt
                </h3>
                <p className="text-xs text-slate-500 mt-1 mb-4">
                  BlueNote AI extracts handwritten & printed text, tasks, contacts, dates, and shopping lists.
                </p>
                <div className="flex flex-wrap justify-center gap-2.5">
                  <button type="button" onClick={() => cameraInputRef.current?.click()} disabled={isProcessing} className="inline-flex items-center gap-2 px-4 py-2 rounded-xl bg-blue-600 hover:bg-blue-700 disabled:opacity-50 text-white text-xs font-semibold shadow-xs transition-colors">
                    <Camera className="w-4 h-4" /> Open Camera
                  </button>
                  <button type="button" onClick={() => fileInputRef.current?.click()} disabled={isProcessing} className="inline-flex items-center gap-2 px-4 py-2 rounded-xl border border-blue-200 dark:border-slate-600 text-blue-700 dark:text-blue-300 text-xs font-semibold hover:bg-blue-50 dark:hover:bg-slate-700 disabled:opacity-50 transition-colors">
                    <Upload className="w-4 h-4" /> Choose Image
                  </button>
                </div>
              </div>

              {isProcessing && activeTab === 'ocr-scanner' && <div role="status" aria-live="polite" className="flex items-center gap-2 rounded-xl border border-blue-200 bg-blue-50 p-3 text-xs text-blue-800 dark:border-blue-900 dark:bg-blue-950/40 dark:text-blue-200"><Loader2 className="h-4 w-4 animate-spin" /> Importing and reading image…</div>}
              {captureMessage && activeTab === 'ocr-scanner' && <div role="status" aria-live="polite" className="rounded-xl border border-emerald-200 bg-emerald-50 p-3 text-xs text-emerald-800 dark:border-emerald-900 dark:bg-emerald-950/30 dark:text-emerald-200">{captureMessage}</div>}
              {captureError && activeTab === 'ocr-scanner' && <div role="alert" className="rounded-xl border border-red-200 bg-red-50 p-3 text-xs text-red-800 dark:border-red-900 dark:bg-red-950/30 dark:text-red-200">{captureError}</div>}
              {ocrPreview && (
                <div className="p-4 rounded-xl bg-blue-50/60 dark:bg-slate-800 border border-blue-100 dark:border-slate-700 space-y-2">
                  <div className="flex items-center justify-between">
                    <span className="text-xs font-bold uppercase tracking-wider text-blue-700 dark:text-blue-400">
                      OCR Extracted Text ({ocrPreview.category}) — Editable Preview
                    </span>
                    <span className="text-xs text-slate-500">{ocrPreview.filename}</span>
                  </div>
                  <div className="flex flex-wrap items-center justify-between gap-2"><span className="text-[11px] text-slate-500">Check the extracted text. Retake or choose another image if anything is missing.</span><button type="button" onClick={() => cameraInputRef.current?.click()} className="text-xs font-semibold text-blue-600 hover:underline">Retake photo</button></div>
                  <textarea
                    value={ocrPreview.ocrText}
                    onChange={(e) => setOcrPreview({ ...ocrPreview, ocrText: e.target.value })}
                    rows={3}
                    className="w-full rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 p-2.5 text-xs font-mono text-slate-800 dark:text-slate-200"
                  />
                </div>
              )}
            </div>
          )}

          {/* Review Screen before saving (Part 2 & Part 4 Requirement) */}
          {extractedItems.length > 0 && (
            <div className="space-y-3 pt-2 border-t border-slate-200 dark:border-slate-800">
              <div className="flex items-center justify-between">
                <div>
                  <h3 className="text-sm font-bold text-slate-900 dark:text-white">
                    AI Review Screen ({extractedItems.filter((i) => i.selected).length} of {extractedItems.length} approved)
                  </h3>
                  <p className="text-xs text-slate-500">
                    Review, edit categories or priorities, or uncheck any item before saving to your workspace.
                  </p>
                </div>
                <button
                  type="button"
                  onClick={() =>
                    setExtractedItems((prev) => prev.map((i) => ({ ...i, selected: true })))
                  }
                  className="text-xs font-semibold text-blue-600 hover:underline"
                >
                  Approve All
                </button>
              </div>

              <div className="space-y-2.5">
                {extractedItems.map((item) => (
                  <div
                    key={item.id}
                    className={`p-3.5 rounded-xl border transition-all ${
                      item.selected
                        ? 'bg-white dark:bg-slate-800 border-blue-200 dark:border-slate-700 shadow-2xs'
                        : 'bg-slate-50 dark:bg-slate-900 border-slate-200 dark:border-slate-800 opacity-60'
                    }`}
                  >
                    <div className="flex items-start gap-3">
                      <input
                        type="checkbox"
                        checked={item.selected}
                        onChange={(e) => updateItemField(item.id, 'selected', e.target.checked)}
                        className="mt-1 h-4 w-4 rounded border-slate-300 text-blue-600 focus:ring-blue-500"
                      />
                      <div className="flex-1 min-w-0 space-y-2">
                        <div className="flex flex-wrap items-center gap-2">
                          <div className="inline-flex items-center gap-1.5 px-2 py-0.5 rounded-md bg-slate-100 dark:bg-slate-700 text-xs font-semibold">
                            {getCategoryIcon(item.category)}
                            <select
                              value={item.category}
                              onChange={(e) =>
                                updateItemField(item.id, 'category', e.target.value as EntityType)
                              }
                              className="bg-transparent text-slate-800 dark:text-slate-100 focus:outline-none cursor-pointer"
                            >
                              <option value="task">Task</option>
                              <option value="reminder">Reminder</option>
                              <option value="event">Calendar Event</option>
                              <option value="contact">Contact</option>
                              <option value="shopping">Shopping List Item</option>
                              <option value="note">Note / Idea</option>
                              <option value="link">Saved Link</option>
                              <option value="project">Project</option>
                            </select>
                          </div>

                          {(item.category === 'task' || item.category === 'reminder') && (
                            <select
                              value={item.priority || 'Medium'}
                              onChange={(e) =>
                                updateItemField(item.id, 'priority', e.target.value as PriorityLevel)
                              }
                              className="text-xs px-2 py-0.5 rounded-md border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-800 font-medium"
                            >
                              <option value="Critical">Critical Priority</option>
                              <option value="High">High Priority</option>
                              <option value="Medium">Medium Priority</option>
                              <option value="Low">Low Priority</option>
                              <option value="Someday">Someday</option>
                            </select>
                          )}

                          <span className="text-[11px] text-emerald-700 bg-emerald-50 px-2 py-0.5 rounded-md font-medium">
                            {item.confidence}% AI Confidence
                          </span>
                        </div>

                        <input
                          type="text"
                          value={item.title}
                          onChange={(e) => updateItemField(item.id, 'title', e.target.value)}
                          className="w-full text-sm font-semibold text-slate-900 dark:text-white bg-transparent border-b border-transparent focus:border-blue-500 focus:outline-none"
                        />

                        <p className="text-xs text-slate-500">{item.aiReasoning}</p>
                      </div>

                      <button
                        type="button"
                        onClick={() =>
                          setExtractedItems((prev) => prev.filter((x) => x.id !== item.id))
                        }
                        className="p-1 text-slate-400 hover:text-red-600 transition-colors"
                        title="Discard item"
                      >
                        <Trash2 className="w-4 h-4" />
                      </button>
                    </div>
                  </div>
                ))}
              </div>
            </div>
          )}
        </div>

        {/* Footer */}
        <div className="flex items-center justify-between px-6 py-4 bg-slate-50 dark:bg-slate-800/70 border-t border-slate-200 dark:border-slate-800">
          <span className="text-xs text-slate-500">
            All saved items are automatically indexed in your Second Brain Knowledge Graph.
          </span>
          <div className="flex items-center gap-2.5">
            <button
              type="button"
              onClick={onClose}
              className="px-4 py-2 rounded-xl text-xs font-semibold text-slate-600 hover:bg-slate-200/70 transition-colors"
            >
              Cancel
            </button>
            {(extractedItems.length > 0 || ocrPreview) && (
              <button
                type="button"
                onClick={handleSaveSelected}
                className="inline-flex items-center gap-1.5 px-5 py-2 rounded-xl bg-blue-600 hover:bg-blue-700 text-white text-xs font-semibold shadow-sm transition-colors"
              >
                <Check className="w-4 h-4" />
                {ocrPreview ? `Save OCR Document${extractedItems.length ? ` + ${extractedItems.filter((i) => i.selected).length} Items` : ''} to Files` : `Save ${extractedItems.filter((i) => i.selected).length} Items to BlueNote`}
              </button>
            )}
          </div>
        </div>
      </div>
    </div>
  );
};
