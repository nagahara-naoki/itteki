precision highp float;

uniform sampler2D tBackground;
uniform vec2 uResolution;
uniform float uTime;
uniform float uTensionPercent;
uniform float uPulsePhase;
uniform float uIridescence;
uniform float uPeakAzimuthRad;
uniform float uPeakLoadRatio;

varying vec3 vWorldPos;
varying vec3 vWorldNormal;
varying vec2 vXzMm;
varying float vRadialRatio;
varying float vRippleMm;

// Thin-film spectral interference palette for surfactant oil sheen
vec3 thinFilmSpectrum(float opd) {
  vec3 phase = vec3(0.0, 2.094, 4.188);
  return 0.5 + 0.5 * cos(6.28318 * opd + phase);
}

// Animated crystal water caustics pattern
float causticsPattern(vec2 p, float t) {
  vec2 uv = p * 0.11;
  float c1 = sin(uv.x * 3.7 + t * 1.4 + cos(uv.y * 3.1 - t * 1.1));
  float c2 = cos(uv.x * 2.9 - t * 1.2 + sin(uv.y * 4.3 + t * 1.5));
  float raw = abs(c1 + c2);
  return pow(clamp(1.0 - raw * 0.5, 0.0, 1.0), 3.4);
}

void main() {
  vec3 N = normalize(vWorldNormal);
  vec3 V = normalize(cameraPosition - vWorldPos);
  float NdotV = clamp(dot(N, V), 0.0, 1.0);

  // Screen-space UV for underwater refraction sampling
  vec2 screenUv = gl_FragCoord.xy / max(uResolution, vec2(1.0));
  vec2 refractOffset = N.xz * (0.055 + 0.025 * vRadialRatio);

  // RGB Chromatic aberration across curved meniscus dome
  float rChan = texture2D(tBackground, clamp(screenUv + refractOffset * 0.90, 0.002, 0.998)).r;
  float gChan = texture2D(tBackground, clamp(screenUv + refractOffset * 1.00, 0.002, 0.998)).g;
  float bChan = texture2D(tBackground, clamp(screenUv + refractOffset * 1.10, 0.002, 0.998)).b;
  vec3 refracted = vec3(rChan, gChan, bChan);

  // Subtle emerald-cyan water absorption tint & animated caustics
  vec3 waterTint = vec3(0.76, 0.95, 0.98);
  float caustic = causticsPattern(vXzMm + N.xz * 14.0, uTime);
  vec3 underwater = refracted * waterTint + vec3(0.06, 0.24, 0.27) * caustic * 0.55;

  // Schlick Fresnel F = F0 + (1 - F0) * (1 - N.V)^5
  float F0 = 0.024;
  float fresnel = F0 + (1.0 - F0) * pow(1.0 - NdotV, 5.0);

  // Warm bar overhead key spotlight + cool crystal rim fill reflection
  vec3 R = reflect(-V, N);
  vec3 keyLightDir = normalize(vec3(0.32, 0.88, 0.34));
  vec3 rimLightDir = normalize(vec3(-0.55, 0.42, -0.72));

  float specKey = pow(max(dot(R, keyLightDir), 0.0), 96.0);
  float specSoft = pow(max(dot(R, keyLightDir), 0.0), 18.0);
  float specRim = pow(max(dot(R, rimLightDir), 0.0), 32.0);

  vec3 envReflection = mix(
    vec3(0.05, 0.09, 0.13),
    vec3(0.68, 0.86, 0.95),
    clamp(R.y * 0.65 + 0.35, 0.0, 1.0)
  );
  envReflection += vec3(1.0, 0.92, 0.78) * specSoft * 0.32;
  envReflection += vec3(0.55, 0.88, 1.0) * specRim * 0.45;

  // Section 8.2 (4): Detergent thin-film rainbow iridescence
  if (uIridescence > 0.001) {
    float swirl = sin(vXzMm.x * 0.19 + uTime * 0.7) * cos(vXzMm.y * 0.21 - uTime * 0.5);
    float opd = 1.65 * NdotV + vRadialRatio * 0.85 + swirl * 0.28 + vRippleMm * 0.4;
    vec3 oilRainbow = thinFilmSpectrum(opd);
    envReflection = mix(envReflection, oilRainbow * 1.15, uIridescence * 0.72);
    fresnel = clamp(fresnel + uIridescence * 0.16, 0.0, 1.0);
  }

  vec3 color = mix(underwater, envReflection, clamp(fresnel * 1.35 + 0.06, 0.0, 0.94));
  // Crisp crystal specular pinpoint highlight
  color += vec3(1.0, 0.97, 0.90) * specKey * 1.35;

  // Crisp meniscus contact-line highlight at outer rim
  float rimSheen = smoothstep(0.89, 0.995, vRadialRatio) * (0.35 + 0.65 * (1.0 - NdotV));
  color += vec3(0.42, 0.82, 0.96) * rimSheen * 0.38;

  // Section 8.2 (3): Red-Zone (T >= 85%) heartbeat subsurface amber-coral rim pulsation
  if (uTensionPercent >= 85.0) {
    float redIntensity = clamp((uTensionPercent - 85.0) / 14.0, 0.0, 1.0);
    float pulse = 0.5 + 0.5 * sin(uPulsePhase);
    float sharpBeat = pow(pulse, 2.2);
    float rimBand = smoothstep(0.86, 0.995, vRadialRatio);

    // Directional warning hotspot near peak rim load azimuth
    float fragAzimuth = atan(vXzMm.y, vXzMm.x);
    float azDiff = abs(atan(sin(fragAzimuth - uPeakAzimuthRad), cos(fragAzimuth - uPeakAzimuthRad)));
    float sectorHotspot = smoothstep(0.85, 0.0, azDiff) * clamp((uPeakLoadRatio - 0.82) / 0.18, 0.0, 1.0);

    vec3 warningGlow = mix(vec3(1.0, 0.58, 0.16), vec3(1.0, 0.24, 0.18), redIntensity);
    float glowAmount = rimBand * (0.18 + 0.55 * sharpBeat * redIntensity + 0.45 * sectorHotspot);
    color += warningGlow * glowAmount;
  }

  gl_FragColor = vec4(color, 0.96);
}
