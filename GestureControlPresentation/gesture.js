/**
 * Pure gesture recognition engine for HandDeck.
 * Coordinates follow MediaPipe normalized space [0..1]; X is mirrored (1 - x)
 * so movements match the user's mirrored webcam preview.
 */

export const HAND_CONNECTIONS = [
  [0, 1], [1, 2], [2, 3], [3, 4],
  [0, 5], [5, 6], [6, 7], [7, 8],
  [5, 9], [9, 10], [10, 11], [11, 12],
  [9, 13], [13, 14], [14, 15], [15, 16],
  [13, 17], [17, 18], [18, 19], [19, 20],
  [0, 17],
];

const PALM_INDICES = [0, 5, 9, 13, 17];

export function clamp(val, min, max) {
  return Math.max(min, Math.min(max, val));
}

function dist2D(a, b) {
  return Math.hypot(a.x - b.x, a.y - b.y);
}

function isFingerExtended(lm, mcpIdx, pipIdx, tipIdx) {
  const wrist = lm[0];
  const dTip = dist2D(wrist, lm[tipIdx]);
  const dPip = dist2D(wrist, lm[pipIdx]);
  const dMcp = dist2D(wrist, lm[mcpIdx]);
  return dTip > dPip * 1.12 && dTip > dMcp * 1.32;
}

function isFingerCurled(lm, pipIdx, tipIdx) {
  const wrist = lm[0];
  return dist2D(wrist, lm[tipIdx]) < dist2D(wrist, lm[pipIdx]) * 1.06;
}

/**
 * Classify a 21-point MediaPipe hand landmark array into a discrete posture.
 */
export function classifyPosture(landmarks) {
  if (!landmarks || landmarks.length < 21) {
    return "NONE";
  }

  const wrist = landmarks[0];
  const palmSize = dist2D(wrist, landmarks[9]);
  if (palmSize < 1e-4) {
    return "NONE";
  }

  const indexExt = isFingerExtended(landmarks, 5, 6, 8);
  const middleExt = isFingerExtended(landmarks, 9, 10, 12);
  const ringExt = isFingerExtended(landmarks, 13, 14, 16);
  const pinkyExt = isFingerExtended(landmarks, 17, 18, 20);

  const indexCurled = isFingerCurled(landmarks, 6, 8);
  const middleCurled = isFingerCurled(landmarks, 10, 12);
  const ringCurled = isFingerCurled(landmarks, 14, 16);
  const pinkyCurled = isFingerCurled(landmarks, 18, 20);

  // Fist: all four fingers curled and thumb tucked near the palm
  const thumbNearPalm = dist2D(landmarks[4], landmarks[9]) < palmSize * 1.05;
  if (indexCurled && middleCurled && ringCurled && pinkyCurled && thumbNearPalm) {
    return "FIST";
  }

  // Index Point: index clearly extended, middle/ring/pinky closed
  const indexDominatesMiddle = dist2D(wrist, landmarks[8]) > dist2D(wrist, landmarks[12]) * 1.15;
  if (indexExt && !middleExt && !ringExt && !pinkyExt && indexDominatesMiddle) {
    return "POINT";
  }

  // Open Palm: all four main fingers extended
  if (indexExt && middleExt && ringExt && pinkyExt) {
    return "OPEN_PALM";
  }

  return "NEUTRAL";
}

export function getMirroredPalmCenter(landmarks) {
  let sx = 0;
  let sy = 0;
  for (const idx of PALM_INDICES) {
    sx += 1 - landmarks[idx].x;
    sy += landmarks[idx].y;
  }
  return {
    x: sx / PALM_INDICES.length,
    y: sy / PALM_INDICES.length,
  };
}

function normalizeHandsInput(handsInput) {
  if (!handsInput || !Array.isArray(handsInput) || handsInput.length === 0) {
    return [];
  }
  // Support single-hand [21 pts] input as well as [[21 pts], ...]
  if (typeof handsInput[0]?.x === "number") {
    return handsInput.length >= 21 ? [handsInput] : [];
  }
  return handsInput.filter((h) => Array.isArray(h) && h.length >= 21);
}

export class GestureEngine {
  constructor(options = {}) {
    this.config = {
      swipeWindowMs: 380,
      minSwipeTimeMs: 70,
      minSwipeDistance: 0.18,
      horizontalDominance: 1.55,
      swipeCooldownMs: 950,
      palmGraceMs: 120,
      fistHoldMs: 1000,
      fistGraceMs: 140,
      laserMargin: 0.12,
      laserSmoothing: 0.38,
      ...options,
    };

    this.isLocked = false;
    this.swipeHistory = [];
    this.lastPalmTime = -Infinity;
    this.cooldownUntil = -Infinity;
    this.fistHoldStart = null;
    this.fistLastSeen = -Infinity;
    this.fistAwaitRelease = false;
    this.nonFistSince = -Infinity;
    this.laserPos = null;
  }

  setLocked(locked) {
    this.isLocked = Boolean(locked);
    this.swipeHistory = [];
    this.laserPos = null;
    this.fistHoldStart = null;
  }

  update(handsInput, nowMs) {
    const hands = normalizeHandsInput(handsInput);
    const handCount = hands.length;
    const primaryHand = handCount >= 1 ? hands[0] : null;
    const posture = primaryHand ? classifyPosture(primaryHand) : "NONE";

    let swipe = null;
    let lockToggled = false;
    let fistProgress = 0;

    // 1. Fist 1-second hold (primary hand)
    const isFistHoldActive = Boolean(primaryHand) && posture === "FIST";

    if (isFistHoldActive) {
      this.fistLastSeen = nowMs;
      this.nonFistSince = -Infinity;

      if (!this.fistAwaitRelease) {
        if (this.fistHoldStart === null) {
          this.fistHoldStart = nowMs;
        }
        const elapsed = nowMs - this.fistHoldStart;
        fistProgress = clamp(elapsed / this.config.fistHoldMs, 0, 1);

        if (elapsed >= this.config.fistHoldMs) {
          this.isLocked = !this.isLocked;
          lockToggled = true;
          this.fistAwaitRelease = true;
          this.fistHoldStart = null;
          this.swipeHistory = [];
          this.laserPos = null;
          fistProgress = 0;
        }
      }
    } else {
      if (this.nonFistSince === -Infinity) {
        this.nonFistSince = nowMs;
      }
      if (nowMs - this.fistLastSeen > this.config.fistGraceMs) {
        this.fistHoldStart = null;
      }
      if (this.fistAwaitRelease && nowMs - this.nonFistSince >= this.config.fistGraceMs) {
        this.fistAwaitRelease = false;
      }
    }

    // 2. If locked, ignore swipe and laser
    if (this.isLocked) {
      this.swipeHistory = [];
      this.laserPos = null;
      const label = fistProgress > 0
        ? `UNLOCKING ${Math.round(fistProgress * 100)}%`
        : "LOCKED";
      return {
        posture,
        handCount,
        isLocked: true,
        swipe: null,
        lockToggled,
        fistProgress,
        cooldownProgress: 0,
        laser: null,
        label,
      };
    }

    // 3. Laser pointer (single hand index point)
    if (primaryHand && posture === "POINT") {
      this.swipeHistory = [];
      const tip = primaryHand[8];
      const mx = 1 - tip.x;
      const my = tip.y;
      const m = this.config.laserMargin;
      const tx = clamp((mx - m) / (1 - 2 * m), 0, 1);
      const ty = clamp((my - m) / (1 - 2 * m), 0, 1);

      if (!this.laserPos) {
        this.laserPos = { x: tx, y: ty };
      } else {
        const a = this.config.laserSmoothing;
        this.laserPos = {
          x: this.laserPos.x + (tx - this.laserPos.x) * a,
          y: this.laserPos.y + (ty - this.laserPos.y) * a,
        };
      }
    } else {
      this.laserPos = null;
    }

    // 4. Open palm swipe detection
    const inSwipeCooldown = nowMs < this.cooldownUntil;
    const swipeCooldownProgress = inSwipeCooldown
      ? clamp((this.cooldownUntil - nowMs) / this.config.swipeCooldownMs, 0, 1)
      : 0;

    if (primaryHand && posture === "OPEN_PALM") {
      this.lastPalmTime = nowMs;

      if (!inSwipeCooldown) {
        const center = getMirroredPalmCenter(primaryHand);
        this.swipeHistory.push({ t: nowMs, x: center.x, y: center.y });

        const cutoff = nowMs - this.config.swipeWindowMs;
        while (this.swipeHistory.length > 0 && this.swipeHistory[0].t < cutoff) {
          this.swipeHistory.shift();
        }

        for (let i = 0; i < this.swipeHistory.length; i++) {
          const sample = this.swipeHistory[i];
          const dt = nowMs - sample.t;
          if (dt < this.config.minSwipeTimeMs) {
            break;
          }
          const dx = center.x - sample.x;
          const dy = center.y - sample.y;
          const absDx = Math.abs(dx);
          const absDy = Math.abs(dy);

          if (
            absDx >= this.config.minSwipeDistance &&
            absDx >= absDy * this.config.horizontalDominance
          ) {
            swipe = dx < 0 ? "next" : "prev";
            this.cooldownUntil = nowMs + this.config.swipeCooldownMs;
            this.swipeHistory = [];
            break;
          }
        }
      }
    } else if (nowMs - this.lastPalmTime > this.config.palmGraceMs) {
      this.swipeHistory = [];
    }

    // 5. Status label
    let label = "READY";
    if (swipe === "next") {
      label = "SWIPE NEXT";
    } else if (swipe === "prev") {
      label = "SWIPE PREV";
    } else if (fistProgress > 0) {
      label = `LOCKING ${Math.round(fistProgress * 100)}%`;
    } else if (inSwipeCooldown) {
      label = "COOLDOWN";
    } else if (posture === "OPEN_PALM") {
      label = "OPEN PALM";
    } else if (posture === "POINT") {
      label = "LASER POINT";
    } else if (posture === "FIST") {
      label = "FIST";
    } else if (posture === "NEUTRAL") {
      label = "HAND DETECTED";
    } else {
      label = "NO HAND";
    }

    return {
      posture,
      handCount,
      isLocked: false,
      swipe,
      lockToggled,
      fistProgress,
      cooldownProgress: swipeCooldownProgress,
      laser: this.laserPos ? { ...this.laserPos } : null,
      label,
    };
  }
}
