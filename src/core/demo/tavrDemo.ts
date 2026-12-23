import type { DecodedFrame, DicomFrameSource, DicomSeries } from '../../types/dicom';
import { formatCarmAngle } from '../dicom/parser';

const SIZE = 512;

/** Deterministic pseudo-random noise for authentic fluoroscopy quantum mottle */
function hashNoise(x: number, y: number, seed: number): number {
  let n = (x * 374761393 + y * 668265263 + seed * 1442695041) | 0;
  n = (n ^ (n >>> 13)) * 1274126177;
  return ((n ^ (n >>> 16)) >>> 0) / 4294967295 - 0.5;
}

/**
 * Draw realistic fluoroscopy DSA canvas frame and extract single-channel 8-bit grayscale
 * so W/L brightness/contrast dragging works identically to real XA DICOM files.
 */
function renderSyntheticDsaFrame(
  variant: 'root-angio' | 'valve-deploy' | 'post-tavr',
  frameIdx: number,
  totalFrames: number
): DecodedFrame {
  const canvas = document.createElement('canvas');
  canvas.width = SIZE;
  canvas.height = SIZE;
  const ctx = canvas.getContext('2d', { willReadFrequently: true })!;

  const t = frameIdx / Math.max(1, totalFrames - 1);
  // Simulate ~72 bpm cardiac pulsatility at 15 fps (~12.5 frames/beat)
  const beatPhase = (frameIdx / 12.5) * Math.PI * 2;
  const pulse = Math.sin(beatPhase);
  const pulseX = pulse * 3.2;
  const pulseY = Math.cos(beatPhase) * 2.4;

  // 1. Bright fluoroscopic background (in cath lab DSA, X-ray attenuation makes contrast/metal DARK)
  ctx.fillStyle = '#090909';
  ctx.fillRect(0, 0, SIZE, SIZE);

  // Fluoroscopy circular detector aperture with soft vignette
  ctx.save();
  ctx.beginPath();
  ctx.arc(SIZE / 2, SIZE / 2, SIZE * 0.485, 0, Math.PI * 2);
  ctx.clip();

  const bgGrad = ctx.createRadialGradient(SIZE * 0.5, SIZE * 0.48, 30, SIZE * 0.5, SIZE * 0.5, SIZE * 0.5);
  bgGrad.addColorStop(0, '#c6c9cc');
  bgGrad.addColorStop(0.65, '#9ea4aa');
  bgGrad.addColorStop(1, '#585f66');
  ctx.fillStyle = bgGrad;
  ctx.fillRect(0, 0, SIZE, SIZE);

  // Subtle thoracic spine column on the left-center
  const spineGrad = ctx.createLinearGradient(110, 0, 210, 0);
  spineGrad.addColorStop(0, 'rgba(60,65,72,0)');
  spineGrad.addColorStop(0.5, 'rgba(55,60,68,0.28)');
  spineGrad.addColorStop(1, 'rgba(60,65,72,0)');
  ctx.fillStyle = spineGrad;
  ctx.fillRect(105, 0, 110, SIZE);

  // Vertebral bodies + subtle rib shadows
  ctx.fillStyle = 'rgba(48, 52, 58, 0.16)';
  for (let y = 30; y < SIZE; y += 56) {
    ctx.beginPath();
    ctx.roundRect(130, y, 56, 40, 8);
    ctx.fill();
  }
  ctx.strokeStyle = 'rgba(70, 75, 82, 0.13)';
  ctx.lineWidth = 18;
  for (let i = 0; i < 6; i++) {
    ctx.beginPath();
    ctx.moveTo(40, 60 + i * 74);
    ctx.quadraticCurveTo(240, 28 + i * 74, 480, 95 + i * 74);
    ctx.stroke();
  }

  // Cardiac silhouette soft attenuation
  const heartGrad = ctx.createRadialGradient(295 + pulseX, 315 + pulseY, 20, 290, 315, 165);
  heartGrad.addColorStop(0, 'rgba(50, 54, 60, 0.34)');
  heartGrad.addColorStop(0.7, 'rgba(60, 64, 70, 0.18)');
  heartGrad.addColorStop(1, 'rgba(60, 64, 70, 0)');
  ctx.fillStyle = heartGrad;
  ctx.fillRect(100, 120, 360, 360);

  // 2. Temporary RV pacing wire (characteristic TAVR landmark)
  ctx.strokeStyle = 'rgba(26, 28, 32, 0.85)';
  ctx.lineWidth = 2.2;
  ctx.beginPath();
  ctx.moveTo(212, SIZE);
  ctx.bezierCurveTo(222, 410, 245, 360, 330 + pulseX * 0.7, 378 + pulseY * 0.7);
  ctx.stroke();
  // Radiopaque pacing electrode tip
  ctx.fillStyle = '#121315';
  ctx.beginPath();
  ctx.arc(330 + pulseX * 0.7, 378 + pulseY * 0.7, 3.2, 0, Math.PI * 2);
  ctx.fill();

  // 3. Contrast bolus injection dynamics (dark iodine attenuation in DSA)
  const drawAorticContrast = (opacity: number, postTavr: boolean) => {
    if (opacity <= 0.01) return;
    ctx.save();
    ctx.translate(pulseX, pulseY);
    ctx.globalAlpha = opacity;

    // Ascending aorta + aortic arch silhouette
    ctx.fillStyle = 'rgba(24, 27, 32, 0.86)';
    ctx.beginPath();
    ctx.moveTo(228, 288);
    // Left coronary sinus bulge
    ctx.bezierCurveTo(212, 268, 214, 240, 232, 224);
    // Ascending aorta left wall
    ctx.bezierCurveTo(240, 175, 250, 118, 284, 78);
    // Arch top
    ctx.bezierCurveTo(318, 44, 366, 62, 372, 112);
    // Arch inner / right wall
    ctx.bezierCurveTo(342, 102, 322, 118, 314, 155);
    // Ascending aorta right wall
    ctx.bezierCurveTo(304, 196, 308, 228, 318, 248);
    // Non-coronary sinus bulge (lowest cusp in coplanar TAVR view)
    ctx.bezierCurveTo(324, 274, 306, 298, 282, 302);
    // Annular plane (crisp flat bottom in post-TAVR, slight leaflet indentation pre-TAVR)
    if (postTavr) {
      ctx.lineTo(228, 288);
    } else {
      ctx.quadraticCurveTo(256, 305, 228, 288);
    }
    ctx.closePath();
    ctx.fill();

    // Soft edge blur via stroke
    ctx.strokeStyle = 'rgba(38, 42, 48, 0.42)';
    ctx.lineWidth = 5;
    ctx.stroke();

    // Left Main + LAD + LCx coronary branches
    ctx.strokeStyle = 'rgba(20, 22, 26, 0.78)';
    ctx.lineCap = 'round';
    ctx.lineWidth = 4.2;
    ctx.beginPath();
    ctx.moveTo(225, 254);
    ctx.quadraticCurveTo(192, 252, 168, 268);
    ctx.stroke();
    // LAD descending
    ctx.lineWidth = 3.0;
    ctx.beginPath();
    ctx.moveTo(168, 268);
    ctx.bezierCurveTo(148, 292, 142, 332, 152, 374);
    ctx.stroke();
    // LCx branch
    ctx.lineWidth = 2.6;
    ctx.beginPath();
    ctx.moveTo(168, 268);
    ctx.bezierCurveTo(188, 294, 206, 324, 232, 344);
    ctx.stroke();

    // Right Coronary Artery (RCA)
    ctx.lineWidth = 3.2;
    ctx.beginPath();
    ctx.moveTo(312, 252);
    ctx.bezierCurveTo(348, 260, 376, 296, 368, 348);
    ctx.bezierCurveTo(364, 374, 344, 396, 318, 404);
    ctx.stroke();

    // Subtle trace LV leak only in pre-TAVR root angio (purely illustrative)
    if (!postTavr && opacity > 0.35) {
      ctx.fillStyle = 'rgba(42, 46, 52, 0.22)';
      ctx.beginPath();
      ctx.ellipse(246, 318, 26, 18, -0.35, 0, Math.PI * 2);
      ctx.fill();
    }

    ctx.restore();
  };

  // 4. Pigtail catheter in Non-Coronary Cusp (NCC)
  const drawPigtail = () => {
    ctx.save();
    ctx.translate(pulseX * 0.85, pulseY * 0.85);
    ctx.strokeStyle = 'rgba(18, 20, 24, 0.92)';
    ctx.lineWidth = 2.6;
    ctx.beginPath();
    ctx.moveTo(342, 0);
    ctx.bezierCurveTo(334, 82, 316, 148, 294, 224);
    ctx.quadraticCurveTo(286, 266, 280, 286);
    ctx.stroke();
    // Classic curled pigtail loop at NCC base
    ctx.lineWidth = 2.4;
    ctx.beginPath();
    ctx.arc(274, 283, 8.5, 0.2, Math.PI * 1.95);
    ctx.stroke();
    ctx.restore();
  };

  // 5. Self-expanding TAVR nitinol diamond-lattice valve frame
  const drawTavrStent = (deployProgress: number, showDeliverySystem: boolean) => {
    ctx.save();
    ctx.translate(268 + pulseX, 272 + pulseY);
    ctx.rotate(-0.22);

    if (showDeliverySystem) {
      // Stiff guidewire curled in LV apex
      ctx.strokeStyle = 'rgba(14, 16, 20, 0.95)';
      ctx.lineWidth = 2.4;
      ctx.beginPath();
      ctx.moveTo(46, -270);
      ctx.bezierCurveTo(28, -140, 8, -40, 0, 58);
      ctx.bezierCurveTo(-4, 98, 24, 118, 42, 98);
      ctx.bezierCurveTo(54, 82, 38, 66, 22, 74);
      ctx.stroke();

      // Delivery catheter capsule retracting upward as deployProgress goes 0 -> 1
      const capsuleBottom = 26 - deployProgress * 76;
      ctx.fillStyle = 'rgba(20, 22, 26, 0.92)';
      ctx.fillRect(-7, -260, 14, 260 + capsuleBottom);

      // Radiopaque nosecone tip
      ctx.beginPath();
      ctx.moveTo(-6, 46);
      ctx.lineTo(6, 46);
      ctx.lineTo(0, 68);
      ctx.closePath();
      ctx.fill();
    }

    // Diamond lattice stent (bottom annular inflow expands first, then outflow crown)
    const rows = 5;
    const cols = 6;
    const frameHeight = 76;
    const topY = -44;

    ctx.strokeStyle = 'rgba(16, 18, 22, 0.9)';
    ctx.lineWidth = 1.6;

    for (let r = 0; r < rows; r++) {
      const rowNorm = r / rows; // 0 = outflow (top), 1 = inflow (bottom)
      const nextNorm = (r + 1) / rows;
      // Bottom rows expand earlier than top rows
      const expandAt = (yNorm: number) => {
        const localDeploy = Math.max(0, Math.min(1, deployProgress * 1.45 - (1 - yNorm) * 0.42));
        const baseHalfW = yNorm < 0.35 ? 36 : yNorm > 0.7 ? 27 : 23; // Classic hourglass self-expanding profile
        return 6 + (baseHalfW - 6) * localDeploy;
      };

      const y0 = topY + rowNorm * frameHeight;
      const y1 = topY + nextNorm * frameHeight;
      const yMid = (y0 + y1) / 2;
      const w0 = expandAt(rowNorm);
      const w1 = expandAt(nextNorm);
      const wMid = expandAt((rowNorm + nextNorm) / 2);

      for (let c = 0; c < cols; c++) {
        const xFrac0 = -1 + (c / cols) * 2;
        const xFrac1 = -1 + ((c + 1) / cols) * 2;
        const xMid = (xFrac0 + xFrac1) / 2;

        ctx.beginPath();
        ctx.moveTo(xMid * w0, y0);
        ctx.lineTo(xFrac1 * wMid, yMid);
        ctx.lineTo(xMid * w1, y1);
        ctx.lineTo(xFrac0 * wMid, yMid);
        ctx.closePath();
        ctx.stroke();
      }
    }

    // Radiopaque annular marker band dots
    const markerW = 6 + 21 * Math.min(1, deployProgress * 1.6);
    ctx.fillStyle = '#0B0C0E';
    for (let k = -2; k <= 2; k++) {
      ctx.beginPath();
      ctx.arc((k / 2.2) * markerW, 24, 2.3, 0, Math.PI * 2);
      ctx.fill();
    }

    ctx.restore();
  };

  // Compose specific clinical variant
  if (variant === 'root-angio') {
    // Contrast bolus ramps up at frame 8, peaks frames 18..36, washes out by frame 55
    const rampIn = Math.max(0, Math.min(1, (t - 0.1) / 0.16));
    const washOut = 1 - Math.max(0, Math.min(1, (t - 0.62) / 0.32));
    const contrast = rampIn * washOut * (0.85 + 0.15 * Math.sin(beatPhase));
    drawAorticContrast(contrast, false);
    drawPigtail();
  } else if (variant === 'valve-deploy') {
    const deploy = Math.max(0.05, Math.min(1, (t - 0.08) / 0.78));
    // Brief confirmation puff midway
    const puff = Math.max(0, 1 - Math.abs(t - 0.45) / 0.18) * 0.45;
    drawAorticContrast(puff, false);
    drawPigtail();
    drawTavrStent(deploy, true);
  } else {
    // Post-TAVR root angiogram
    const rampIn = Math.max(0, Math.min(1, (t - 0.08) / 0.15));
    const washOut = 1 - Math.max(0, Math.min(1, (t - 0.64) / 0.3));
    const contrast = rampIn * washOut * 0.92;
    drawAorticContrast(contrast, true);
    drawTavrStent(1.0, false);
    drawPigtail();
  }

  ctx.restore(); // End circular aperture clip

  // Simulated burned-in hospital PHI banner at top edge (demonstrates privacy edge mask!)
  ctx.fillStyle = 'rgba(0, 0, 0, 0.75)';
  ctx.fillRect(0, 0, SIZE, 28);
  ctx.fillStyle = '#d4d8de';
  ctx.font = '600 11px "JetBrains Mono", monospace';
  ctx.fillText('DEMO CARDIAC HOSP · PATIENT: ZHANG SAN · ID: 20260418 · TAVR', 14, 18);

  // Extract grayscale channel + realistic fluoroscopy quantum grain
  const imgData = ctx.getImageData(0, 0, SIZE, SIZE).data;
  const pixels = new Uint8Array(SIZE * SIZE);
  let minVal = 255;
  let maxVal = 0;

  for (let y = 0; y < SIZE; y++) {
    for (let x = 0; x < SIZE; x++) {
      const i = y * SIZE + x;
      let v = imgData[i * 4];
      if (v > 14 && y >= 28) {
        v += hashNoise(x, y, frameIdx + 17) * 14;
      }
      const clamped = v < 0 ? 0 : v > 255 ? 255 : v | 0;
      pixels[i] = clamped;
      if (clamped < minVal) minVal = clamped;
      if (clamped > maxVal) maxVal = clamped;
    }
  }

  return {
    width: SIZE,
    height: SIZE,
    samplesPerPixel: 1,
    photometricInterpretation: 'MONOCHROME2',
    pixelData: pixels,
    rescaleSlope: 1,
    rescaleIntercept: 0,
    minVal,
    maxVal,
  };
}

/**
 * Synthesize realistic 12-bit Hounsfield Unit (HU) axial CTA slice through the aortic root.
 * Moving through slices transitions smoothly from ascending aorta -> 3-cusp cloverleaf root -> LVOT.
 */
function renderSyntheticCtaSlice(sliceIdx: number, totalSlices: number): DecodedFrame {
  const z = sliceIdx / Math.max(1, totalSlices - 1); // 0 = cranial (ascending aorta), 1 = caudal (LVOT)
  const pixels = new Int16Array(SIZE * SIZE);
  const cx = SIZE / 2;
  const cy = SIZE / 2;

  // Anatomical parameters varying with Z slice
  const rootCx = cx - 8 + z * 10;
  const rootCy = cy - 12 + z * 16;
  const cloverStrength = Math.exp(-Math.pow((z - 0.52) / 0.18, 2)); // Peak 3-sinus cloverleaf around mid-slices
  const calcStrength = Math.exp(-Math.pow((z - 0.56) / 0.1, 2)); // Dense calcific nodules at annulus/cusps

  let minVal = 32767;
  let maxVal = -32768;

  for (let y = 0; y < SIZE; y++) {
    const dyBody = (y - cy) / 172;
    for (let x = 0; x < SIZE; x++) {
      const dxBody = (x - cx) / 215;
      const bodyR2 = dxBody * dxBody + dyBody * dyBody;
      let hu = -1000; // Air outside body

      if (bodyR2 <= 1.0) {
        // Subcutaneous fat & chest wall soft tissue
        hu = bodyR2 > 0.84 ? -95 : 42;

        // Left & Right lung parenchyma (-780 HU)
        const lx = (x - (cx - 102)) / 78;
        const ly = (y - (cy + 14)) / 108;
        const rx = (x - (cx + 104)) / 76;
        const ry = (y - (cy + 14)) / 106;
        if (lx * lx + ly * ly < 1.0 || rx * rx + ry * ry < 1.0) {
          hu = -785;
        }

        // Mediastinal heart & blood pool silhouette
        const hx = (x - (cx + 12)) / 92;
        const hy = (y - (cy - 18)) / 86;
        if (hx * hx + hy * hy < 1.0) {
          hu = 55;
        }

        // Thoracic vertebral body (posterior bone +620 HU) & spinal canal (+35 HU)
        const vx = (x - cx) / 34;
        const vy = (y - (cy + 112)) / 28;
        const vr2 = vx * vx + vy * vy;
        if (vr2 < 1.0) {
          hu = vr2 > 0.65 ? 720 : 340;
        }
        const scx = (x - cx) / 13;
        const scy = (y - (cy + 136)) / 12;
        if (scx * scx + scy * scy < 1.0) {
          hu = 25;
        }

        // Sternum (anterior bone +580 HU)
        if (Math.abs(x - cx) < 28 && Math.abs(y - (cy - 148)) < 11) {
          hu = 590;
        }

        // Descending aorta (contrast enhanced +370 HU)
        const dax = x - (cx + 30);
        const day = y - (cy + 66);
        if (dax * dax + day * day < 21 * 21) {
          hu = 375;
        }

        // Pulmonary artery / RVOT (+190 HU)
        const pax = (x - (cx + 52)) / 32;
        const pay = (y - (cy - 54)) / 24;
        if (pax * pax + pay * pay < 1.0) {
          hu = 185;
        }

        // Contrast-enhanced Aortic Root (3-sinus cloverleaf +410 HU)
        const ax = x - rootCx;
        const ay = y - rootCy;
        const angle = Math.atan2(ay, ax);
        const r = Math.hypot(ax, ay);
        const baseRadius = 31 + cloverStrength * 6;
        const cloverRadius = baseRadius * (1 + 0.16 * cloverStrength * Math.cos(3 * angle + 0.45));

        if (r < cloverRadius) {
          hu = 415;
          // Subtle valve leaflet dark coaptation Mercedes-star lines around cusp plane
          if (cloverStrength > 0.6) {
            const star = Math.abs(Math.sin(1.5 * angle + 0.22));
            if (star < 0.08 && r < cloverRadius * 0.85) {
              hu = 95;
            }
          }
        } else if (r < cloverRadius + 3.2) {
          hu = 75; // Aortic wall
        }

        // Dense calcific nodules on NCC & RCC cusps (+960 HU)
        if (calcStrength > 0.15) {
          const c1 = Math.hypot(ax - 22, ay + 14);
          const c2 = Math.hypot(ax + 19, ay + 18);
          if (c1 < 8.5 * calcStrength || c2 < 6.5 * calcStrength) {
            hu = Math.round(420 + 580 * calcStrength);
          }
        }

        // Mild realistic CT quantum noise
        hu += Math.round(hashNoise(x, y, sliceIdx + 101) * 28);
      }

      const idx = y * SIZE + x;
      pixels[idx] = hu;
      if (hu < minVal) minVal = hu;
      if (hu > maxVal) maxVal = hu;
    }
  }

  return {
    width: SIZE,
    height: SIZE,
    samplesPerPixel: 1,
    photometricInterpretation: 'MONOCHROME2',
    pixelData: pixels,
    rescaleSlope: 1,
    rescaleIntercept: 0,
    minVal,
    maxVal,
  };
}

function buildDsaFrames(
  idPrefix: string,
  variant: 'root-angio' | 'valve-deploy' | 'post-tavr',
  count: number
): DicomFrameSource[] {
  const frames: DicomFrameSource[] = [];
  for (let i = 0; i < count; i++) {
    const idx = i;
    frames.push({
      id: `${idPrefix}-f${idx}`,
      frameIndex: idx,
      instanceNumber: idx + 1,
      sliceLocation: null,
      imagePositionZ: null,
      decode: async () => renderSyntheticDsaFrame(variant, idx, count),
    });
  }
  return frames;
}

function buildCtaFrames(idPrefix: string, count: number): DicomFrameSource[] {
  const frames: DicomFrameSource[] = [];
  for (let i = 0; i < count; i++) {
    const idx = i;
    const zPos = 120 - idx * 1.2;
    frames.push({
      id: `${idPrefix}-s${idx}`,
      frameIndex: idx,
      instanceNumber: idx + 1,
      sliceLocation: zPos,
      imagePositionZ: zPos,
      decode: async () => renderSyntheticCtaSlice(idx, count),
    });
  }
  return frames;
}

/** Create complete synthetic TAVR clinical study for immediate interactive testing */
export function createTavrDemoStudy(): DicomSeries[] {
  const commonPatient = {
    studyDate: '2026-12-23',
    studyDescription: 'TAVR 术中 DSA 与 术前 CTA 演示病例',
    patientName: 'DEMO^TAVR CASE 01',
    patientId: 'TAVR-2026-001',
    patientSex: 'M',
    patientAge: '076Y',
    institutionName: 'DEMO STRUCTURAL HEART CENTER',
    transferSyntax: 'SYNTHETIC_DEMO',
    isDemo: true,
  };

  return [
    {
      ...commonPatient,
      id: 'demo-dsa-1',
      seriesNumber: 1,
      seriesDescription: '主动脉根部定位造影 (Coplanar)',
      modality: 'XA',
      group: 'DSA',
      isMultiFrame: true,
      frameCount: 60,
      nativeFps: 15,
      rows: SIZE,
      columns: SIZE,
      angle: formatCarmAngle(26, -12),
      acquisitionTime: '09:14:22',
      sliceThickness: null,
      kvp: 82,
      defaultWL: { width: 225, center: 122, invert: false },
      frames: buildDsaFrames('demo-dsa-1', 'root-angio', 60),
    },
    {
      ...commonPatient,
      id: 'demo-dsa-2',
      seriesNumber: 2,
      seriesDescription: '自膨式瓣膜定位释放 (Deployment)',
      modality: 'XA',
      group: 'DSA',
      isMultiFrame: true,
      frameCount: 72,
      nativeFps: 15,
      rows: SIZE,
      columns: SIZE,
      angle: formatCarmAngle(30, 8),
      acquisitionTime: '09:28:05',
      sliceThickness: null,
      kvp: 86,
      defaultWL: { width: 225, center: 122, invert: false },
      frames: buildDsaFrames('demo-dsa-2', 'valve-deploy', 72),
    },
    {
      ...commonPatient,
      id: 'demo-dsa-3',
      seriesNumber: 3,
      seriesDescription: '术后根部造影评估 (Post-TAVR)',
      modality: 'XA',
      group: 'DSA',
      isMultiFrame: true,
      frameCount: 48,
      nativeFps: 15,
      rows: SIZE,
      columns: SIZE,
      angle: formatCarmAngle(24, -10),
      acquisitionTime: '09:35:41',
      sliceThickness: null,
      kvp: 80,
      defaultWL: { width: 225, center: 122, invert: false },
      frames: buildDsaFrames('demo-dsa-3', 'post-tavr', 48),
    },
    {
      ...commonPatient,
      id: 'demo-cta-4',
      seriesNumber: 4,
      seriesDescription: '主动脉根部薄层 CTA (0.6mm)',
      modality: 'CT',
      group: 'CTA',
      isMultiFrame: false,
      frameCount: 48,
      nativeFps: 12,
      rows: SIZE,
      columns: SIZE,
      angle: formatCarmAngle(null, null),
      acquisitionTime: '08:42:10',
      sliceThickness: 0.6,
      kvp: 100,
      defaultWL: { width: 800, center: 180, invert: false },
      frames: buildCtaFrames('demo-cta-4', 48),
    },
  ];
}
