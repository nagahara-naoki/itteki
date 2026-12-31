uniform float uBaseYMm;
uniform float uCenterHeightMm;
uniform float uSubBrimConcaveMm;
uniform float uRadiusMm;
uniform float uMmToWorld;
uniform float uOverflowProgress;
uniform float uBreachAzimuthRad;
uniform sampler2D tRipple;

varying vec3 vWorldPos;
varying vec3 vWorldNormal;
varying vec2 vXzMm;
varying float vRadialRatio;
varying float vRippleMm;

float sampleRippleMm(vec2 xzMm) {
  vec2 uv = clamp((xzMm + uRadiusMm) / (2.0 * uRadiusMm), 0.005, 0.995);
  return texture2D(tRipple, uv).r;
}

float computeSurfaceHeightMm(vec2 xzMm) {
  float r = min(uRadiusMm, length(xzMm));
  float u = clamp(r / uRadiusMm, 0.0, 1.0);

  float staticH = 0.0;
  if (uCenterHeightMm > 0.0001) {
    // Section 4.2: h_static(r) = h_center * (1 - (r/R)^3.2), pinned at r = R with crisp capillary shoulder at 0.97R
    float profile = 1.0 - pow(u, 3.2);
    float shoulder = smoothstep(1.0, 0.968, u);
    staticH = uCenterHeightMm * mix(profile, pow(profile, 0.86), 0.45) * shoulder;
  } else {
    // Sub-brim concave wetting meniscus (+0.25mm upward curve right at glass inner wall)
    staticH = uSubBrimConcaveMm * pow(u, 8.0);
  }

  float ripple = sampleRippleMm(xzMm);
  // Pin outer contact ring to glass edge while letting inner 0.97R bulge crest strongly
  float edgeWeight = smoothstep(1.0, 0.955, u);

  // If overflowing, pull down lip slightly toward the breach azimuth
  float breachDip = 0.0;
  if (uOverflowProgress > 0.001) {
    float ang = atan(xzMm.y, xzMm.x);
    float dAng = abs(atan(sin(ang - uBreachAzimuthRad), cos(ang - uBreachAzimuthRad)));
    float sectorMask = smoothstep(0.65, 0.0, dAng) * smoothstep(0.65, 1.0, u);
    breachDip = -0.85 * uOverflowProgress * sectorMask;
  }

  return uBaseYMm + staticH + ripple * edgeWeight + breachDip;
}

void main() {
  vec2 xzMm = position.xz / uMmToWorld;
  float r = length(xzMm);
  vXzMm = xzMm;
  vRadialRatio = clamp(r / uRadiusMm, 0.0, 1.0);
  vRippleMm = sampleRippleMm(xzMm);

  float hCenter = computeSurfaceHeightMm(xzMm);

  // 4-neighbor finite difference normal recalculation (clamped slightly inside R for accurate rim slope)
  float eps = 0.55;
  vec2 safeXz = r > (uRadiusMm - eps - 0.05) && r > 0.001
    ? xzMm * ((uRadiusMm - eps - 0.05) / r)
    : xzMm;

  float hL = computeSurfaceHeightMm(safeXz - vec2(eps, 0.0));
  float hR = computeSurfaceHeightMm(safeXz + vec2(eps, 0.0));
  float hD = computeSurfaceHeightMm(safeXz - vec2(0.0, eps));
  float hU = computeSurfaceHeightMm(safeXz + vec2(0.0, eps));

  vec3 localNormal = normalize(vec3(hL - hR, 2.0 * eps, hD - hU));

  vec3 displacedLocal = vec3(position.x, hCenter * uMmToWorld, position.z);
  vec4 worldPosition = modelMatrix * vec4(displacedLocal, 1.0);

  vWorldPos = worldPosition.xyz;
  vWorldNormal = normalize(mat3(modelMatrix) * localNormal);

  gl_Position = projectionMatrix * viewMatrix * worldPosition;
}
