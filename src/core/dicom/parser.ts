import dicomParser from 'dicom-parser';
import type { CarmAngle, DicomFrameSource, DicomSeries, ImportSummary, ModalityGroup } from '../../types/dicom';
import {
  decodeDicomFrame,
  isEncapsulatedTransferSyntax,
  TRANSFER_SYNTAX,
  type RawPixelMeta,
} from './decoders';

const IGNORED_NAMES = new Set(['dicomdir', '.ds_store', 'thumbs.db', 'autorun.inf', 'desktop.ini']);
const IGNORED_EXTS = new Set([
  '.txt',
  '.xml',
  '.json',
  '.html',
  '.htm',
  '.pdf',
  '.exe',
  '.dll',
  '.ini',
  '.log',
  '.jpg',
  '.jpeg',
  '.png',
  '.gif',
  '.mp4',
  '.mov',
  '.zip',
  '.rar',
]);

function shouldSkipFilename(name: string): boolean {
  const lower = name.toLowerCase();
  if (IGNORED_NAMES.has(lower) || lower.startsWith('._')) return true;
  const dot = lower.lastIndexOf('.');
  if (dot > 0) {
    const ext = lower.slice(dot);
    if (IGNORED_EXTS.has(ext)) return true;
  }
  return false;
}

function safeString(dataSet: dicomParser.DataSet, tag: string, fallback = ''): string {
  try {
    const v = dataSet.string(tag);
    return v ? v.trim() : fallback;
  } catch {
    return fallback;
  }
}

function safeFloat(dataSet: dicomParser.DataSet, tag: string): number | null {
  try {
    const raw = dataSet.string(tag);
    if (!raw) return null;
    // Multi-valued DICOM decimal string (e.g. "400\\40") -> take first value
    const first = raw.split('\\')[0]?.trim();
    const num = Number.parseFloat(first);
    return Number.isFinite(num) ? num : null;
  } catch {
    return null;
  }
}

function safeInt(dataSet: dicomParser.DataSet, tag: string, fallback: number): number {
  const v = safeFloat(dataSet, tag);
  return v !== null ? Math.round(v) : fallback;
}

function parseImagePositionZ(dataSet: dicomParser.DataSet): number | null {
  const raw = safeString(dataSet, 'x00200032');
  if (!raw) return null;
  const parts = raw.split('\\').map((p) => Number.parseFloat(p));
  if (parts.length >= 3 && Number.isFinite(parts[2])) return parts[2];
  return null;
}

export function formatCarmAngle(primary: number | null, secondary: number | null): CarmAngle {
  if (primary === null && secondary === null) {
    return { primary: null, secondary: null, label: '', fileSafe: '' };
  }
  const parts: string[] = [];
  const safeParts: string[] = [];

  if (primary !== null) {
    const rounded = Math.round(primary);
    if (rounded === 0) {
      parts.push('AP 0°');
      safeParts.push('AP0');
    } else if (rounded > 0) {
      parts.push(`LAO ${rounded}°`);
      safeParts.push(`LAO${rounded}`);
    } else {
      parts.push(`RAO ${Math.abs(rounded)}°`);
      safeParts.push(`RAO${Math.abs(rounded)}`);
    }
  }

  if (secondary !== null) {
    const rounded = Math.round(secondary);
    if (rounded > 0) {
      parts.push(`CRA ${rounded}°`);
      safeParts.push(`CRA${rounded}`);
    } else if (rounded < 0) {
      parts.push(`CAU ${Math.abs(rounded)}°`);
      safeParts.push(`CAU${Math.abs(rounded)}`);
    }
  }

  return {
    primary,
    secondary,
    label: parts.join(' / '),
    fileSafe: safeParts.join('_'),
  };
}

function formatDicomTime(raw: string): string {
  const clean = raw.replace(/[^0-9]/g, '');
  if (clean.length >= 6) {
    return `${clean.slice(0, 2)}:${clean.slice(2, 4)}:${clean.slice(4, 6)}`;
  }
  if (clean.length >= 4) {
    return `${clean.slice(0, 2)}:${clean.slice(2, 4)}`;
  }
  return '';
}

function formatDicomDate(raw: string): string {
  const clean = raw.replace(/[^0-9]/g, '');
  if (clean.length >= 8) {
    return `${clean.slice(0, 4)}-${clean.slice(4, 6)}-${clean.slice(6, 8)}`;
  }
  return raw;
}

function classifyModalityGroup(modality: string, isMultiFrame: boolean): ModalityGroup {
  const m = modality.toUpperCase();
  if (m === 'XA' || m === 'XRF' || m === 'RF' || m === 'BI' || m === 'ANGIO') {
    return 'DSA';
  }
  if (m === 'CT' || m === 'CTA' || m === 'MR') {
    return 'CTA';
  }
  return isMultiFrame ? 'DSA' : 'OTHER';
}

function inferNativeFps(dataSet: dicomParser.DataSet, modality: string): number {
  const cineRate = safeFloat(dataSet, 'x00180040');
  if (cineRate && cineRate > 0.5 && cineRate <= 120) return Math.round(cineRate * 10) / 10;

  const recRate = safeFloat(dataSet, 'x00082144');
  if (recRate && recRate > 0.5 && recRate <= 120) return Math.round(recRate * 10) / 10;

  const frameTimeMs = safeFloat(dataSet, 'x00181063');
  if (frameTimeMs && frameTimeMs > 5 && frameTimeMs < 5000) {
    return Math.max(1, Math.min(60, Math.round((1000 / frameTimeMs) * 10) / 10));
  }

  return modality.toUpperCase() === 'CT' ? 12 : 15;
}

/** Recursively extract all File objects from Drag & Drop (supports nested hospital CD folders) */
export async function extractFilesFromDataTransfer(dataTransfer: DataTransfer): Promise<File[]> {
  const items = Array.from(dataTransfer.items ?? []);
  const entries = items
    .map((item) => (typeof item.webkitGetAsEntry === 'function' ? item.webkitGetAsEntry() : null))
    .filter((entry): entry is FileSystemEntry => entry !== null);

  if (entries.length === 0) {
    return Array.from(dataTransfer.files ?? []);
  }

  const files: File[] = [];

  async function readAllDirectoryEntries(reader: FileSystemDirectoryReader): Promise<FileSystemEntry[]> {
    const all: FileSystemEntry[] = [];
    while (true) {
      const batch = await new Promise<FileSystemEntry[]>((resolve, reject) => {
        reader.readEntries(resolve, reject);
      });
      if (batch.length === 0) break;
      all.push(...batch);
    }
    return all;
  }

  async function walk(entry: FileSystemEntry): Promise<void> {
    if (entry.isFile) {
      const fileEntry = entry as FileSystemFileEntry;
      try {
        const file = await new Promise<File>((resolve, reject) => fileEntry.file(resolve, reject));
        files.push(file);
      } catch {
        // Ignore unreadable system files
      }
    } else if (entry.isDirectory) {
      const dirEntry = entry as FileSystemDirectoryEntry;
      try {
        const children = await readAllDirectoryEntries(dirEntry.createReader());
        for (const child of children) {
          await walk(child);
        }
      } catch {
        // Ignore unreadable subdirectories
      }
    }
  }

  for (const entry of entries) {
    await walk(entry);
  }
  return files;
}

interface ParsedSingleFileGroup {
  key: string;
  seriesNumber: number;
  seriesDescription: string;
  modality: string;
  rows: number;
  columns: number;
  angle: CarmAngle;
  acquisitionTime: string;
  studyDate: string;
  studyDescription: string;
  patientName: string;
  patientId: string;
  patientSex: string;
  patientAge: string;
  institutionName: string;
  sliceThickness: number | null;
  kvp: number | null;
  transferSyntax: string;
  nativeFps: number;
  windowWidth: number | null;
  windowCenter: number | null;
  frames: DicomFrameSource[];
}

/**
 * Parse a list of local Files (e.g. from a dragged TAVR folder) into grouped, playable DicomSeries.
 * Strictly client-side in memory; zero network transfer.
 */
export async function parseDicomFiles(
  files: File[],
  onProgress?: (scanned: number, total: number) => void
): Promise<{ series: DicomSeries[]; summary: ImportSummary }> {
  const multiFrameSeries: DicomSeries[] = [];
  const singleFrameGroups = new Map<string, ParsedSingleFileGroup>();
  const warnings: string[] = [];

  let dicomFilesParsed = 0;
  let skippedFiles = 0;

  for (let i = 0; i < files.length; i++) {
    const file = files[i];
    if (i % 10 === 0 || i === files.length - 1) {
      onProgress?.(i + 1, files.length);
    }

    if (file.size < 132 || shouldSkipFilename(file.name)) {
      skippedFiles++;
      continue;
    }

    let buffer: ArrayBuffer;
    try {
      buffer = await file.arrayBuffer();
    } catch {
      skippedFiles++;
      continue;
    }

    const byteArray = new Uint8Array(buffer);
    let dataSet: dicomParser.DataSet;
    try {
      // Standard Part 10 DICOM check ("DICM" at offset 128)
      const isPart10 =
        byteArray.length > 132 &&
        byteArray[128] === 0x44 &&
        byteArray[129] === 0x49 &&
        byteArray[130] === 0x43 &&
        byteArray[131] === 0x4d;

      dataSet = isPart10
        ? dicomParser.parseDicom(byteArray)
        : dicomParser.parseDicom(byteArray, { TransferSyntaxUID: TRANSFER_SYNTAX.IMPLICIT_VR_LE });
    } catch {
      skippedFiles++;
      continue;
    }

    const pixelDataElement = dataSet.elements.x7fe00010;
    if (!pixelDataElement) {
      // Skip non-image DICOMs (DICOMDIR, SR structured reports, dose reports)
      skippedFiles++;
      continue;
    }

    const rows = dataSet.uint16('x00280010') ?? 0;
    const columns = dataSet.uint16('x00280011') ?? 0;
    if (rows < 8 || columns < 8) {
      skippedFiles++;
      continue;
    }

    dicomFilesParsed++;

    const transferSyntax = safeString(dataSet, 'x00020010', TRANSFER_SYNTAX.EXPLICIT_VR_LE);
    const modality = safeString(dataSet, 'x00080060', 'OT').toUpperCase();
    const numberOfFrames = Math.max(1, safeInt(dataSet, 'x00280008', 1));
    const bitsAllocated = dataSet.uint16('x00280100') ?? 8;
    const bitsStored = dataSet.uint16('x00280101') ?? bitsAllocated;
    const highBit = dataSet.uint16('x00280102') ?? bitsStored - 1;
    const pixelRepresentation = dataSet.uint16('x00280103') ?? 0;
    const samplesPerPixel = dataSet.uint16('x00280002') ?? 1;
    const planarConfiguration = dataSet.uint16('x00280006') ?? 0;
    const photometricInterpretation = safeString(dataSet, 'x00280004', 'MONOCHROME2');
    const rescaleSlope = safeFloat(dataSet, 'x00281053') ?? 1;
    const rescaleIntercept = safeFloat(dataSet, 'x00281052') ?? 0;

    const meta: RawPixelMeta = {
      rows,
      columns,
      bitsAllocated,
      bitsStored,
      highBit,
      pixelRepresentation,
      samplesPerPixel,
      planarConfiguration,
      photometricInterpretation,
      rescaleSlope,
      rescaleIntercept,
      transferSyntax,
    };

    const primaryAngle = safeFloat(dataSet, 'x00181510');
    const secondaryAngle = safeFloat(dataSet, 'x00181511');
    const angle = formatCarmAngle(primaryAngle, secondaryAngle);

    const seriesUid = safeString(dataSet, 'x0020000e', `file-${file.name}`);
    const sopUid = safeString(dataSet, 'x00080018', `${seriesUid}-${i}`);
    const seriesNumber = safeInt(dataSet, 'x00200011', 0);
    const instanceNumber = safeInt(dataSet, 'x00200013', i + 1);
    const sliceLocation = safeFloat(dataSet, 'x00201041');
    const imagePositionZ = parseImagePositionZ(dataSet);
    const seriesDescription =
      safeString(dataSet, 'x0008103e') || safeString(dataSet, 'x00081030') || `${modality} 序列 #${seriesNumber || i + 1}`;
    const acquisitionTime =
      formatDicomTime(safeString(dataSet, 'x00080032')) ||
      formatDicomTime(safeString(dataSet, 'x00080033')) ||
      formatDicomTime(safeString(dataSet, 'x00080031'));
    const studyDate = formatDicomDate(safeString(dataSet, 'x00080020'));
    const studyDescription = safeString(dataSet, 'x00081030');
    const patientName = safeString(dataSet, 'x00100010').replace(/\^+/g, ' ').trim();
    const patientId = safeString(dataSet, 'x00100020');
    const patientSex = safeString(dataSet, 'x00100040');
    const patientAge = safeString(dataSet, 'x00101010');
    const institutionName = safeString(dataSet, 'x00080080');
    const sliceThickness = safeFloat(dataSet, 'x00180050');
    const kvp = safeFloat(dataSet, 'x00180060');
    const windowWidth = safeFloat(dataSet, 'x00281051');
    const windowCenter = safeFloat(dataSet, 'x00281050');
    const nativeFps = inferNativeFps(dataSet, modality);

    // Prepare frame extractor for this file
    const encapsulated = Boolean(pixelDataElement.encapsulatedPixelData) || isEncapsulatedTransferSyntax(transferSyntax);
    let cachedOffsetTable: number[] | undefined;

    const extractFrameBytes = (frameIdx: number): Uint8Array => {
      if (encapsulated) {
        if (numberOfFrames === 1 && pixelDataElement.fragments && pixelDataElement.fragments.length > 0) {
          return dicomParser.readEncapsulatedPixelDataFromFragments(
            dataSet,
            pixelDataElement,
            0,
            pixelDataElement.fragments.length
          );
        }
        if (pixelDataElement.basicOffsetTable && pixelDataElement.basicOffsetTable.length > 0) {
          return dicomParser.readEncapsulatedImageFrame(dataSet, pixelDataElement, frameIdx);
        }
        if (!cachedOffsetTable) {
          cachedOffsetTable = dicomParser.createJPEGBasicOffsetTable(dataSet, pixelDataElement);
        }
        return dicomParser.readEncapsulatedImageFrame(dataSet, pixelDataElement, frameIdx, cachedOffsetTable);
      }

      const bytesPerSample = Math.ceil(bitsAllocated / 8);
      const frameByteLength = rows * columns * samplesPerPixel * bytesPerSample;
      const offset = pixelDataElement.dataOffset + frameIdx * frameByteLength;
      return new Uint8Array(
        dataSet.byteArray.buffer,
        dataSet.byteArray.byteOffset + offset,
        Math.min(frameByteLength, dataSet.byteArray.byteLength - offset)
      );
    };

    if (numberOfFrames > 1) {
      // Multi-frame dynamic sequence (e.g. DSA / XA / Cine) -> stands as its own playable series
      const frames: DicomFrameSource[] = [];
      for (let f = 0; f < numberOfFrames; f++) {
        const frameIdx = f;
        frames.push({
          id: `${sopUid}-f${f}`,
          frameIndex: f,
          instanceNumber: f + 1,
          sliceLocation: null,
          imagePositionZ: null,
          decode: () => decodeDicomFrame(extractFrameBytes(frameIdx), meta),
        });
      }

      const defaultWL = await computeInitialWL(frames, windowWidth, windowCenter, modality, warnings, file.name);
      multiFrameSeries.push({
        id: `${sopUid}-${i}`,
        seriesNumber: seriesNumber || multiFrameSeries.length + 1,
        seriesDescription,
        modality,
        group: classifyModalityGroup(modality, true),
        isMultiFrame: true,
        frameCount: numberOfFrames,
        nativeFps,
        rows,
        columns,
        angle,
        acquisitionTime,
        studyDate,
        studyDescription,
        patientName,
        patientId,
        patientSex,
        patientAge,
        institutionName,
        sliceThickness,
        kvp,
        transferSyntax,
        defaultWL,
        frames,
      });
    } else {
      // Single-frame DICOM -> group into CTA/CT or static series by SeriesInstanceUID
      let group = singleFrameGroups.get(seriesUid);
      if (!group) {
        group = {
          key: seriesUid,
          seriesNumber,
          seriesDescription,
          modality,
          rows,
          columns,
          angle,
          acquisitionTime,
          studyDate,
          studyDescription,
          patientName,
          patientId,
          patientSex,
          patientAge,
          institutionName,
          sliceThickness,
          kvp,
          transferSyntax,
          nativeFps,
          windowWidth,
          windowCenter,
          frames: [],
        };
        singleFrameGroups.set(seriesUid, group);
      }

      group.frames.push({
        id: `${sopUid}-${i}`,
        frameIndex: 0,
        instanceNumber,
        sliceLocation,
        imagePositionZ,
        decode: () => decodeDicomFrame(extractFrameBytes(0), meta),
      });
    }
  }

  // Finalize grouped single-frame series (sort slices spatially or by InstanceNumber)
  const groupedSeries: DicomSeries[] = [];
  for (const g of singleFrameGroups.values()) {
    g.frames.sort((a, b) => {
      if (a.imagePositionZ !== null && b.imagePositionZ !== null && a.imagePositionZ !== b.imagePositionZ) {
        return b.imagePositionZ - a.imagePositionZ; // Cranial -> Caudal standard axial order
      }
      if (a.sliceLocation !== null && b.sliceLocation !== null && a.sliceLocation !== b.sliceLocation) {
        return b.sliceLocation - a.sliceLocation;
      }
      return a.instanceNumber - b.instanceNumber;
    });

    const defaultWL = await computeInitialWL(g.frames, g.windowWidth, g.windowCenter, g.modality, warnings, g.seriesDescription);
    groupedSeries.push({
      id: g.key,
      seriesNumber: g.seriesNumber || groupedSeries.length + 1,
      seriesDescription: g.seriesDescription,
      modality: g.modality,
      group: classifyModalityGroup(g.modality, false),
      isMultiFrame: false,
      frameCount: g.frames.length,
      nativeFps: g.nativeFps,
      rows: g.rows,
      columns: g.columns,
      angle: g.angle,
      acquisitionTime: g.acquisitionTime,
      studyDate: g.studyDate,
      studyDescription: g.studyDescription,
      patientName: g.patientName,
      patientId: g.patientId,
      patientSex: g.patientSex,
      patientAge: g.patientAge,
      institutionName: g.institutionName,
      sliceThickness: g.sliceThickness,
      kvp: g.kvp,
      transferSyntax: g.transferSyntax,
      defaultWL,
      frames: g.frames,
    });
  }

  // Combine: DSA dynamic runs first (sorted by time/seriesNumber), then CTA/CT, then OTHER
  const groupRank: Record<ModalityGroup, number> = { DSA: 0, CTA: 1, OTHER: 2 };
  const allSeries = [...multiFrameSeries, ...groupedSeries].sort((a, b) => {
    if (groupRank[a.group] !== groupRank[b.group]) return groupRank[a.group] - groupRank[b.group];
    if (a.acquisitionTime && b.acquisitionTime && a.acquisitionTime !== b.acquisitionTime) {
      return a.acquisitionTime.localeCompare(b.acquisitionTime);
    }
    return a.seriesNumber - b.seriesNumber;
  });

  return {
    series: allSeries,
    summary: {
      totalFilesScanned: files.length,
      dicomFilesParsed,
      skippedFiles,
      seriesCount: allSeries.length,
      warnings,
    },
  };
}

async function computeInitialWL(
  frames: DicomFrameSource[],
  tagWW: number | null,
  tagWC: number | null,
  modality: string,
  warnings: string[],
  label: string
) {
  if (tagWW && tagWW > 1 && tagWC !== null) {
    return { width: Math.round(tagWW), center: Math.round(tagWC), invert: false };
  }

  // CTA fallback preset if tags missing
  if (modality === 'CT') {
    return { width: 700, center: 150, invert: false };
  }

  // Probe middle frame for optimal contrast window
  const midIdx = Math.floor(frames.length / 2);
  try {
    const sample = await frames[midIdx].decode();
    if (sample.samplesPerPixel > 1 || sample.isRgba) {
      return { width: 255, center: 128, invert: false };
    }
    const minHu = sample.minVal * sample.rescaleSlope + sample.rescaleIntercept;
    const maxHu = sample.maxVal * sample.rescaleSlope + sample.rescaleIntercept;
    const span = Math.max(16, maxHu - minHu);
    return {
      width: Math.round(span),
      center: Math.round(minHu + span / 2),
      invert: false,
    };
  } catch (err) {
    warnings.push(`${label}: ${err instanceof Error ? err.message : '帧解码警告'}`);
    return { width: 255, center: 128, invert: false };
  }
}
