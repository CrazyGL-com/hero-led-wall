import { jsx as _jsx } from "react/jsx-runtime";
import * as React from 'react';
import * as THREE from 'three';
import { useHeroAnimationFrame, useHeroAssetGate } from '@crazygl/core';
const VIDEO_RX = /\.(mp4|webm|mov|ogv|ogg|m4v)(\?|#|$)/i;
/* ── Wall shader ────────────────────────────────────────────────────────
   Maps the media onto the inner concave surface of the cylindrical wall
   slice. We do the cover-fit math in the shader so the media keeps its
   native aspect regardless of how the wall is curved/scaled.

   The "surface size" in world units is:
     surfaceW = arcLength = u_radius * u_arcRad
     surfaceH = u_height
   The media has its own intrinsic size (`u_mediaSize`). To cover-fit, we
   compare surface-aspect to media-aspect and scale the dominant axis
   inward — same algorithm used elsewhere in the codebase for image bgs.

   Pixel grid:
     A subtle dot pattern at `u_pixelDensity` dots per world unit. We use
     the surface XY in world units (arcLength_at_uv.x × height_at_uv.y) so
     dots stay square regardless of wall arc / height.
   ─────────────────────────────────────────────────────────────────────── */
const WALL_VERT = /* glsl */ `
varying vec2 vUv;
void main() {
	vUv = uv;
	gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
}
`;
const WALL_FRAG = /* glsl */ `
precision highp float;

// Coordinate spaces in this shader:
//   vUv             — cylinder surface UV; .x along the arc, .y vertical
//   surfaceUV       — vUv + user-controlled offsets (with bounds)
//   coverUV         — surfaceUV after cover-fit remap (preserves media aspect)
// References: SKILL.md "Image-backed background (cover-fit sampling)".

varying vec2 vUv;
uniform sampler2D u_media;
uniform vec2  u_mediaSize;        // pixels (W, H) of the loaded media
uniform float u_haveMedia;        // 1.0 once the media texture is set
uniform vec2  u_surfaceSize;      // (arcLength, height) of the wall in world units
uniform float u_emissive;         // emissive multiplier
uniform float u_gridStrength;     // 0..0.3 — LED pixel-grid overlay
uniform float u_pixelDensity;     // pixels per world unit
uniform float u_vignette;         // 0..1 — corner darkening
uniform vec2  u_mediaOffset;      // (x, y) shift inside the wall (UV units)
uniform float u_warmth;           // 0 = cool tint, 1 = warm tint (subtle)

vec2 coverUV(vec2 uv) {
	// surface aspect = W/H, media aspect = W/H. Scale the larger axis
	// inward so the media fills the surface and the smaller axis is cropped.
	float surfAspect = u_surfaceSize.x / max(u_surfaceSize.y, 1e-3);
	float mediaAspect = u_mediaSize.x / max(u_mediaSize.y, 1e-3);
	vec2 scale = vec2(1.0);
	if (mediaAspect > surfAspect) {
		// Media is wider than surface — crop horizontally.
		scale.x = surfAspect / mediaAspect;
	} else {
		// Media is taller than surface — crop vertically.
		scale.y = mediaAspect / surfAspect;
	}
	return (uv - 0.5) * scale + 0.5;
}

void main() {
	// The wall is a cylinder slice rendered with side: BackSide. Looking at
	// the BackSide of a triangle flips the apparent horizontal direction of
	// its UVs (the geometry's u increases right-to-left from the viewer's
	// perspective). Mirror u back so the media reads left-to-right as
	// authored. v is unaffected.
	vec2 fixedUv = vec2(1.0 - vUv.x, vUv.y);
	// Surface UV with optional user-controlled image offset. The offset is in
	// the wall's UV space; we DON'T wrap — pixels outside [0,1] sample the
	// CLAMPed edge color (we set wrapS/wrapT to ClampToEdge on the texture).
	vec2 surfUV = fixedUv + u_mediaOffset;

	vec3 base;
	if (u_haveMedia > 0.5) {
		vec2 cuv = coverUV(surfUV);
		// Clamp because the texture is CLAMP_TO_EDGE and we don't want the
		// edge pixel smearing across the whole wall when offset pushes uv
		// outside [0,1].
		cuv = clamp(cuv, 0.0, 1.0);
		base = texture2D(u_media, cuv).rgb;
	} else {
		// Fallback: deep blue-grey so the wall isn't a black hole pre-load.
		base = vec3(0.04, 0.05, 0.08);
	}

	// LED-pixel grid overlay. We sample at the surface's world-unit grid so
	// each "pixel" stays roughly square regardless of arc/height. The
	// "dot" inside each cell is centered at (0.5, 0.5) with a small radius.
	// We use the world-unit scale 1/pixelDensity per dot, i.e.
	// dots = surfaceSize * pixelDensity / (something). Tuned so default
	// (density 200) gives a fine but visible grid.
	vec2 worldUV = fixedUv * u_surfaceSize * (u_pixelDensity / 50.0);
	vec2 cell = fract(worldUV);
	float dx = cell.x - 0.5;
	float dy = cell.y - 0.5;
	float dotR = 0.22;       // 22% of the cell — fine dots
	float inDot = step(sqrt(dx*dx + dy*dy), dotR);
	// Grid is a SUBTRACTIVE dim — dark dots over the bright LED → reads as
	// pixel pitch lines on a real LED panel.
	float grid = inDot * u_gridStrength;
	vec3 col = base * (1.0 - grid);

	// Soft vignette: dim near uv.y=0 (bottom of wall) and uv.y=1 (top) so
	// the eye reads the wall as a framed display, not a flat sheet.
	// Centre stays full-strength; edges fade. Also slight side-fade.
	float yTop = smoothstep(1.0, 0.78, fixedUv.y);     // 1 at top, 0 below 0.78
	float yBot = smoothstep(0.0, 0.22, fixedUv.y);     // 1 at bottom, 0 above 0.22
	float vMask = 1.0 - (1.0 - min(yTop, yBot)) * u_vignette;
	col *= vMask;

	// Emissive output — this material is unlit, so we multiply the base
	// directly by emissive and let the renderer's tone-mapping handle it.
	col *= u_emissive;

	// Subtle studio-light tint: blend toward cool (#a8c5ff) or warm
	// (#ffcb88) at low intensity. Capped at 12% strength so it never
	// dominates the actual media colours.
	vec3 cool = vec3(0.66, 0.77, 1.0);
	vec3 warm = vec3(1.0, 0.80, 0.53);
	vec3 tint = mix(cool, warm, u_warmth);
	col = mix(col, col * tint, 0.12);

	gl_FragColor = vec4(col, 1.0);
}
`;
/* ── Floor reflection shader ────────────────────────────────────────────
   A flipped, dimmed copy of the same media, sampled on a floor plane just
   under the wall. Cheap (no second render pass). The strip narrows toward
   the camera with a soft alpha falloff so it reads as "polished floor
   catching the wall's light," not a literal mirror.
   ─────────────────────────────────────────────────────────────────────── */
const FLOOR_VERT = /* glsl */ `
varying vec2 vUv;
void main() {
	vUv = uv;
	gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
}
`;
const FLOOR_FRAG = /* glsl */ `
precision highp float;

// Coordinate spaces:
//   vUv  — plane UV. .x along the arc (matches wall.x), .y is depth toward
//          the camera (0 at the wall base, 1 at the near edge of the
//          reflection strip).

varying vec2 vUv;
uniform sampler2D u_media;
uniform vec2  u_mediaSize;
uniform float u_haveMedia;
uniform vec2  u_surfaceSize;    // wall arcLength, height — used for cover-fit
uniform float u_emissive;
uniform float u_strength;       // master alpha multiplier
uniform vec2  u_mediaOffset;

vec2 coverUV(vec2 uv) {
	float surfAspect = u_surfaceSize.x / max(u_surfaceSize.y, 1e-3);
	float mediaAspect = u_mediaSize.x / max(u_mediaSize.y, 1e-3);
	vec2 scale = vec2(1.0);
	if (mediaAspect > surfAspect) scale.x = surfAspect / mediaAspect;
	else                          scale.y = mediaAspect / surfAspect;
	return (uv - 0.5) * scale + 0.5;
}

void main() {
	if (u_haveMedia < 0.5) {
		gl_FragColor = vec4(0.0);
		return;
	}
	// Floor geometry: PlaneGeometry rotated -π/2 around X. After rotation,
	// local +Y maps to world -Z; so vUv.y = 1 sits at world -Z (FAR from
	// the camera, i.e. AGAINST the wall base) and vUv.y = 0 sits at world
	// +Z (NEAR the camera). The reflection is strongest near the wall
	// (vUv.y near 1) and fades toward the camera.
	//
	// To mirror the wall vertically into the floor, we map the floor
	// fragment's distance from the wall to a wall-V coordinate: at the
	// wall edge (vUv.y=1) we sample the BOTTOM of the wall (wallV near 0);
	// as we approach the camera (vUv.y=0) we sample higher up the wall.
	// mirrorHeight limits how much of the wall is mirrored (0.6 keeps the
	// reflection believable rather than running up the whole wall).
	float mirrorHeight = 0.6;
	float distFromWall = 1.0 - vUv.y;    // 0 at wall, 1 at camera-near edge
	float wallV = distFromWall * mirrorHeight;
	// vUv.x on the floor already runs world-left to world-right (vUv.x=0 →
	// world -X = camera's LEFT). That matches the un-flipped texture u
	// (image left at u=0), so we use vUv.x DIRECTLY here — the wall's own
	// 1-vUv.x flip was specific to the BackSide-rendered cylinder.
	vec2 wallUV = vec2(vUv.x, wallV) + u_mediaOffset;
	vec2 cuv = clamp(coverUV(wallUV), 0.0, 1.0);
	vec3 base = texture2D(u_media, cuv).rgb * u_emissive;

	// Alpha falloff: strongest at the wall edge (vUv.y=1), fading toward
	// the camera. Plus a side falloff so the strip doesn't end abruptly at
	// the arc edges.
	float depthFade = smoothstep(0.0, 1.0, vUv.y);
	depthFade = pow(depthFade, 1.4);
	float sideFade = 1.0 - smoothstep(0.42, 0.55, abs(vUv.x - 0.5));
	float a = u_strength * depthFade * sideFade;
	gl_FragColor = vec4(base, a);
}
`;
/* ── Helpers ─────────────────────────────────────────────────────────── */
function isVideoUrl(url) {
    if (!url)
        return false;
    return VIDEO_RX.test(url);
}
/* Build / rebuild the curved-wall cylinder geometry. We allocate a new
   geometry only when geometry-driving params change. The cylinder is
   centered on the world Y-axis; the camera at (0, 0.5, 4.5) sits INSIDE
   the cylinder and looks at the back wall, so we use BackSide rendering.

   thetaStart / thetaLength choose which slice of the full cylinder to
   render — we center on +Z (the camera's "forward" direction). The arc
   subtends `arcRad` radians; we shift by π/2 so 0° is straight ahead.
*/
function buildWallGeometry(radius, height, arcRad) {
    // THREE.CylinderGeometry parameterizes points as
    //   x = radius * sin(theta), z = radius * cos(theta)
    // so theta=0 → +Z, theta=π/2 → +X, theta=π → -Z, theta=3π/2 → -X.
    // We want the camera at (0, 0.5, +4.5) — looking toward -Z — to see the
    // CONCAVE side of the wall arc, which means the arc geometry must sit
    // on the -Z side of the cylinder. Centre angle = π; arcLength = arcRad.
    const thetaStart = Math.PI - arcRad / 2;
    const radialSegments = 96;
    const heightSegments = 1;
    const openEnded = true;
    const geom = new THREE.CylinderGeometry(radius, radius, height, radialSegments, heightSegments, openEnded, thetaStart, arcRad);
    return geom;
}
export default function LedWallStage(props) {
    const { rootRef, size, input, reducedMotion, wallMedia, mediaOffsetX, mediaOffsetY, screenZ, wallCurvature, wallRadius, wallHeight, wallEmissive, pixelGridStrength, pixelDensity, studioLightWarmth, floorReflection, vignetteStrength, parallaxStrength, } = props;
    const canvasRef = React.useRef(null);
    const rendererRef = React.useRef(null);
    const sceneRef = React.useRef(null);
    const cameraRef = React.useRef(null);
    const wallMeshRef = React.useRef(null);
    const wallMatRef = React.useRef(null);
    const floorMeshRef = React.useRef(null);
    const floorMatRef = React.useRef(null);
    const ambientLightRef = React.useRef(null);
    // Media tracking
    const textureRef = React.useRef(null);
    const videoElRef = React.useRef(null);
    const mediaSizeRef = React.useRef({ w: 1920, h: 1080 });
    const haveMediaRef = React.useRef(false);
    // Smoothed parallax state
    const yawRef = React.useRef(0);
    const pitchRef = React.useRef(0);
    // Hold the hero "not ready" until the wall media (off-DOM image texture or
    // off-DOM video) has settled. The <video> here is created in JS and never
    // added to the DOM, so the wrapper can't observe it automatically.
    const [assetReady, setAssetReady] = React.useState(false);
    useHeroAssetGate(assetReady);
    /* ── One-time renderer + scene + camera + lights ───────────────────── */
    React.useEffect(() => {
        const canvas = canvasRef.current;
        if (!canvas)
            return;
        const renderer = new THREE.WebGLRenderer({
            canvas,
            antialias: true,
            alpha: true,
            premultipliedAlpha: false,
            powerPreference: 'high-performance',
        });
        renderer.setPixelRatio(Math.min(typeof window !== 'undefined' ? window.devicePixelRatio : 1, 1.75));
        renderer.outputColorSpace = THREE.SRGBColorSpace;
        renderer.toneMapping = THREE.ACESFilmicToneMapping;
        renderer.toneMappingExposure = 1.0;
        renderer.setClearColor(0x000000, 0);
        rendererRef.current = renderer;
        const scene = new THREE.Scene();
        // HDRI flash defense: NEVER set scene.background to a texture. The
        // page's CSS gradient shows through the transparent canvas.
        scene.background = null;
        sceneRef.current = scene;
        // Camera sits inside the cylinder at (0, 0, 4.5) looking straight
        // at the wall centre (y=0). This keeps the wall image vertically
        // centred in the canvas, so heading-mode copy (which is also
        // canvas-centred via flex `alignItems: center`) sits directly over
        // the image rather than above it.
        const camera = new THREE.PerspectiveCamera(38, 16 / 9, 0.1, 60);
        camera.position.set(0, 0, 4.5);
        camera.lookAt(0, 0, -wallRadius);
        cameraRef.current = camera;
        // A single dim ambient light tints the (otherwise unlit) wall material
        // indirectly via the tone mapper's exposure — actually, since our
        // wall is a custom ShaderMaterial it ignores lights entirely. We keep
        // an AmbientLight in the scene anyway so future PBR meshes (logo,
        // product) can pick it up. Its colour is driven by studioLightWarmth.
        const amb = new THREE.AmbientLight(0xffffff, 0.0);
        scene.add(amb);
        ambientLightRef.current = amb;
        return () => {
            renderer.dispose();
            if (textureRef.current) {
                textureRef.current.dispose();
                textureRef.current = null;
            }
            const v = videoElRef.current;
            if (v) {
                try {
                    v.pause();
                    v.removeAttribute('src');
                    v.load();
                }
                catch (_) { /* noop */ }
                videoElRef.current = null;
            }
            const wm = wallMeshRef.current;
            if (wm) {
                wm.geometry.dispose();
                wm.material.dispose();
            }
            const fm = floorMeshRef.current;
            if (fm) {
                fm.geometry.dispose();
                fm.material.dispose();
            }
            rendererRef.current = null;
            sceneRef.current = null;
            cameraRef.current = null;
            wallMeshRef.current = null;
            wallMatRef.current = null;
            floorMeshRef.current = null;
            floorMatRef.current = null;
            ambientLightRef.current = null;
        };
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, []);
    /* ── Resize ───────────────────────────────────────────────────────── */
    React.useEffect(() => {
        const renderer = rendererRef.current;
        const camera = cameraRef.current;
        if (!renderer || !camera)
            return;
        const w = Math.max(1, Math.floor(size.width || 1));
        const h = Math.max(1, Math.floor(size.height || 1));
        renderer.setSize(w, h, false);
        camera.aspect = w / h;
        camera.updateProjectionMatrix();
    }, [size.width, size.height]);
    /* ── Build wall + floor mesh when geometry-driving params change ──── */
    React.useEffect(() => {
        const scene = sceneRef.current;
        if (!scene)
            return;
        const arcRad = Math.max(0.01, Math.min(Math.PI, (wallCurvature * Math.PI) / 180));
        const radius = Math.max(1.0, wallRadius);
        const height = Math.max(0.5, wallHeight);
        const arcLength = arcRad * radius;
        /* Wall mesh -------------------------------------------------------- */
        // Tear down old.
        const oldWall = wallMeshRef.current;
        if (oldWall) {
            scene.remove(oldWall);
            oldWall.geometry.dispose();
        }
        if (wallMatRef.current) {
            wallMatRef.current.dispose();
            wallMatRef.current = null;
        }
        const geom = buildWallGeometry(radius, height, arcRad);
        const mat = new THREE.ShaderMaterial({
            uniforms: {
                u_media: { value: textureRef.current },
                u_mediaSize: { value: new THREE.Vector2(mediaSizeRef.current.w, mediaSizeRef.current.h) },
                u_haveMedia: { value: haveMediaRef.current ? 1.0 : 0.0 },
                u_surfaceSize: { value: new THREE.Vector2(arcLength, height) },
                u_emissive: { value: Math.max(0, wallEmissive) },
                u_gridStrength: { value: Math.max(0, pixelGridStrength) },
                u_pixelDensity: { value: Math.max(1, pixelDensity) },
                u_vignette: { value: Math.max(0, Math.min(1, vignetteStrength)) },
                u_mediaOffset: { value: new THREE.Vector2(-mediaOffsetX / Math.max(arcLength, 1e-3), -mediaOffsetY / Math.max(height, 1e-3)) },
                u_warmth: { value: Math.max(0, Math.min(1, studioLightWarmth)) },
            },
            vertexShader: WALL_VERT,
            fragmentShader: WALL_FRAG,
            side: THREE.BackSide, // we look at the INNER concave surface
            transparent: false,
            depthWrite: true,
        });
        wallMatRef.current = mat;
        const mesh = new THREE.Mesh(geom, mat);
        // Mesh centre at world (0, 0, 0). The cylinder is centred on Y so
        // its base sits at y = -height/2. `screenZ` pushes the whole wall
        // closer to (-) or further from (+) the camera; updated per-frame
        // below so dragging the slider responds without rebuilding geom.
        mesh.position.set(0, 0, screenZ);
        scene.add(mesh);
        wallMeshRef.current = mesh;
        /* Floor mesh ------------------------------------------------------- */
        const oldFloor = floorMeshRef.current;
        if (oldFloor) {
            scene.remove(oldFloor);
            oldFloor.geometry.dispose();
        }
        if (floorMatRef.current) {
            floorMatRef.current.dispose();
            floorMatRef.current = null;
        }
        // Floor strip: a plane sized to roughly the arc-length × a portion of
        // the radius (depth from wall toward the camera). It lies on
        // y = -height/2, rotated so its normal points up. The plane stretches
        // from the wall base (z = -radius) toward the camera (z = +radius*0.3).
        const floorW = arcLength * 1.05;
        const floorD = radius + radius * 0.3;
        const floorGeom = new THREE.PlaneGeometry(floorW, floorD, 1, 1);
        const floorMat = new THREE.ShaderMaterial({
            uniforms: {
                u_media: { value: textureRef.current },
                u_mediaSize: { value: new THREE.Vector2(mediaSizeRef.current.w, mediaSizeRef.current.h) },
                u_haveMedia: { value: haveMediaRef.current ? 1.0 : 0.0 },
                u_surfaceSize: { value: new THREE.Vector2(arcLength, height) },
                u_emissive: { value: Math.max(0, wallEmissive) * 0.85 },
                u_strength: { value: Math.max(0, Math.min(1, floorReflection)) },
                u_mediaOffset: { value: new THREE.Vector2(-mediaOffsetX / Math.max(arcLength, 1e-3), -mediaOffsetY / Math.max(height, 1e-3)) },
            },
            vertexShader: FLOOR_VERT,
            fragmentShader: FLOOR_FRAG,
            transparent: true,
            depthWrite: false,
            depthTest: true,
            blending: THREE.NormalBlending,
        });
        floorMatRef.current = floorMat;
        const floorMesh = new THREE.Mesh(floorGeom, floorMat);
        // Rotate to horizontal. PlaneGeometry sits in XY with normal +Z.
        // Rotating -π/2 about X maps local +Y → world -Z and the normal +Z →
        // world +Y (up). So the plane lies face-up, and the floor shader's
        // vUv.y = 1 sits at world -Z (FAR from a +Z camera — the wall base).
        floorMesh.rotation.x = -Math.PI / 2;
        // Centre the floor so its far edge sits at world -radius (wall base)
        // and its near edge sits at -radius + floorD (in front of the camera).
        floorMesh.position.set(0, -height / 2 + 0.001, -radius + floorD / 2);
        scene.add(floorMesh);
        floorMeshRef.current = floorMesh;
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [wallCurvature, wallRadius, wallHeight]);
    /* ── Mutate uniforms when sliders change (no rebuild) ─────────────── */
    React.useEffect(() => {
        const arcRad = Math.max(0.01, Math.min(Math.PI, (wallCurvature * Math.PI) / 180));
        const radius = Math.max(1.0, wallRadius);
        const height = Math.max(0.5, wallHeight);
        const arcLength = arcRad * radius;
        const wm = wallMatRef.current;
        if (wm) {
            wm.uniforms.u_surfaceSize.value.set(arcLength, height);
            wm.uniforms.u_emissive.value = Math.max(0, wallEmissive);
            wm.uniforms.u_gridStrength.value = Math.max(0, pixelGridStrength);
            wm.uniforms.u_pixelDensity.value = Math.max(1, pixelDensity);
            wm.uniforms.u_vignette.value = Math.max(0, Math.min(1, vignetteStrength));
            wm.uniforms.u_mediaOffset.value.set(-mediaOffsetX / Math.max(arcLength, 1e-3), -mediaOffsetY / Math.max(height, 1e-3));
            wm.uniforms.u_warmth.value = Math.max(0, Math.min(1, studioLightWarmth));
        }
        const fm = floorMatRef.current;
        if (fm) {
            fm.uniforms.u_surfaceSize.value.set(arcLength, height);
            fm.uniforms.u_emissive.value = Math.max(0, wallEmissive) * 0.85;
            fm.uniforms.u_strength.value = Math.max(0, Math.min(1, floorReflection));
            fm.uniforms.u_mediaOffset.value.set(-mediaOffsetX / Math.max(arcLength, 1e-3), -mediaOffsetY / Math.max(height, 1e-3));
        }
    }, [
        wallCurvature, wallRadius, wallHeight,
        wallEmissive, pixelGridStrength, pixelDensity, vignetteStrength,
        floorReflection, mediaOffsetX, mediaOffsetY, studioLightWarmth,
    ]);
    /* ── Studio ambient warmth ────────────────────────────────────────── */
    React.useEffect(() => {
        const amb = ambientLightRef.current;
        if (!amb)
            return;
        // 0 = cool blue (#a8c5ff), 1 = warm amber (#ffcb88).
        const t = Math.max(0, Math.min(1, studioLightWarmth));
        const cool = new THREE.Color(0xa8c5ff);
        const warm = new THREE.Color(0xffcb88);
        amb.color.copy(cool).lerp(warm, t);
        // Intensity is intentionally low — the wall is the dominant light
        // source via its emissive shader. The ambient just tints anything
        // else we might add to the scene later.
        amb.intensity = 0.25;
    }, [studioLightWarmth]);
    /* ── Load media (image OR video) ──────────────────────────────────── */
    React.useEffect(() => {
        const url = wallMedia || '';
        // Tear down the previous texture / video. WebKit leak workaround
        // requires we explicitly pause + clear src + reload the video element
        // before dropping it.
        const prevTex = textureRef.current;
        const prevVid = videoElRef.current;
        textureRef.current = null;
        videoElRef.current = null;
        haveMediaRef.current = false;
        // Mark both materials as "no media" so the wall renders the fallback
        // colour while the new media loads.
        const wm = wallMatRef.current;
        const fm = floorMatRef.current;
        if (wm) {
            wm.uniforms.u_haveMedia.value = 0.0;
            wm.uniforms.u_media.value = null;
        }
        if (fm) {
            fm.uniforms.u_haveMedia.value = 0.0;
            fm.uniforms.u_media.value = null;
        }
        // Clean up the OLD resources after assignment swap so we don't drop
        // them while the GPU is still mid-frame using them.
        if (prevTex)
            prevTex.dispose();
        if (prevVid) {
            try {
                prevVid.pause();
                prevVid.removeAttribute('src');
                prevVid.load();
            }
            catch (_) { /* noop */ }
        }
        if (!url) {
            // No media → leave fallback colour up. Nothing to wait for.
            setAssetReady(true);
            return;
        }
        let cancelled = false;
        const applyTexture = (tex, w, h) => {
            if (cancelled) {
                tex.dispose();
                return;
            }
            tex.colorSpace = THREE.SRGBColorSpace;
            tex.wrapS = THREE.ClampToEdgeWrapping;
            tex.wrapT = THREE.ClampToEdgeWrapping;
            tex.minFilter = THREE.LinearFilter;
            tex.magFilter = THREE.LinearFilter;
            tex.generateMipmaps = false;
            tex.flipY = true;
            tex.needsUpdate = true;
            textureRef.current = tex;
            mediaSizeRef.current = { w: Math.max(1, w), h: Math.max(1, h) };
            haveMediaRef.current = true;
            const wm2 = wallMatRef.current;
            const fm2 = floorMatRef.current;
            if (wm2) {
                wm2.uniforms.u_media.value = tex;
                wm2.uniforms.u_haveMedia.value = 1.0;
                wm2.uniforms.u_mediaSize.value.set(mediaSizeRef.current.w, mediaSizeRef.current.h);
            }
            if (fm2) {
                fm2.uniforms.u_media.value = tex;
                fm2.uniforms.u_haveMedia.value = 1.0;
                fm2.uniforms.u_mediaSize.value.set(mediaSizeRef.current.w, mediaSizeRef.current.h);
            }
        };
        if (isVideoUrl(url)) {
            // Video path: HTMLVideoElement + VideoTexture. We wait for
            // `loadedmetadata` so we know the intrinsic size before building
            // the texture — otherwise cover-fit would use the default 1920×1080.
            const v = document.createElement('video');
            v.crossOrigin = 'anonymous';
            v.muted = true;
            v.autoplay = true;
            v.loop = true;
            v.playsInline = true;
            v.preload = 'auto';
            // Set the src AFTER attribute setup so the browser doesn't start
            // fetching before muted/autoplay/etc are ready.
            v.src = url;
            videoElRef.current = v;
            const onMeta = () => {
                if (cancelled)
                    return;
                const w = v.videoWidth || 1920;
                const h = v.videoHeight || 1080;
                const tex = new THREE.VideoTexture(v);
                applyTexture(tex, w, h);
                setAssetReady(true);
                // Try to start playback. Some browsers reject autoplay if the
                // document hasn't been interacted with, but we set muted=true
                // which is the recommended workaround for autoplay policies.
                const playPromise = v.play();
                if (playPromise && typeof playPromise.catch === 'function') {
                    playPromise.catch(() => { });
                }
            };
            v.addEventListener('loadedmetadata', onMeta, { once: true });
            v.addEventListener('error', () => {
                if (cancelled)
                    return;
                // Failure: leave the fallback colour up. The user gets the
                // default deep-blue wall, not a broken hero.
                console.warn('[led-wall] video failed to load:', url);
                setAssetReady(true);
            });
            return () => {
                cancelled = true;
                v.removeEventListener('loadedmetadata', onMeta);
                try {
                    v.pause();
                    v.removeAttribute('src');
                    v.load();
                }
                catch (_) { /* noop */ }
            };
        }
        // Image path: TextureLoader.
        const loader = new THREE.TextureLoader();
        loader.setCrossOrigin('anonymous');
        loader.load(url, (tex) => {
            const img = tex.image;
            const w = (img?.width || img?.naturalWidth || 1920) | 0;
            const h = (img?.height || img?.naturalHeight || 1080) | 0;
            applyTexture(tex, w, h);
            setAssetReady(true);
        }, undefined, () => {
            if (cancelled)
                return;
            console.warn('[led-wall] image failed to load:', url);
            setAssetReady(true);
        });
        return () => {
            cancelled = true;
        };
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [wallMedia]);
    /* ── Live-update screenZ on the wall mesh (no geometry rebuild). ──── */
    React.useEffect(() => {
        const mesh = wallMeshRef.current;
        if (mesh)
            mesh.position.z = screenZ;
    }, [screenZ]);
    /* ── Reduced-motion pause/resume for video ────────────────────────── */
    React.useEffect(() => {
        const v = videoElRef.current;
        if (!v)
            return;
        if (reducedMotion) {
            try {
                v.pause();
            }
            catch (_) { /* noop */ }
        }
        else {
            const p = v.play();
            if (p && typeof p.catch === 'function')
                p.catch(() => { });
        }
    }, [reducedMotion]);
    /* ── Animation loop: parallax + render ────────────────────────────── */
    useHeroAnimationFrame(rootRef, ({ delta }) => {
        const renderer = rendererRef.current;
        const scene = sceneRef.current;
        const camera = cameraRef.current;
        if (!renderer || !scene || !camera)
            return;
        // Pointer parallax — translate the camera ±0.4 X and ±0.2 Y around
        // its base position. Smoothed with exponential ease so dragging is
        // fluid, not jittery.
        const px = (input?.x ?? 0.5) * 2 - 1; // -1..+1
        const py = (input?.y ?? 0.5) * 2 - 1;
        const pStrength = Math.max(0, Math.min(1, parallaxStrength));
        const targetYaw = reducedMotion ? 0 : -px * 0.4 * pStrength;
        // Pointer Y is top-origin in the wrapper; we invert here so dragging
        // DOWN moves the camera DOWN (more natural for users).
        const targetPitch = reducedMotion ? 0 : -py * 0.2 * pStrength;
        const ease = 1 - Math.exp(-Math.max(0.001, delta) * 6.0);
        yawRef.current += (targetYaw - yawRef.current) * ease;
        pitchRef.current += (targetPitch - pitchRef.current) * ease;
        camera.position.set(yawRef.current, pitchRef.current, 4.5);
        // Look toward the wall centre (y=0) so the wall image is canvas-
        // centred. Pitch is applied via a small offset to both camera and
        // look-at so the pointer parallax pans the framing without tilting
        // the wall off-centre.
        camera.lookAt(yawRef.current * 0.5, pitchRef.current * 0.5, -wallRadius);
        renderer.render(scene, camera);
    });
    return (_jsx("canvas", { ref: canvasRef, className: "crazygl-led-wall-canvas", "aria-hidden": "true" }));
}
