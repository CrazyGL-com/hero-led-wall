import * as React from 'react';
import CrazyGLWrapper, {
	useContent,
	useHeroReady,
	type HeroComponentProps,
} from '@crazygl/core';
import metadata from './metadata.json';
import './style.css';

/* ─────────────────────────────────────────────────────────────────────────
   Hero Video on Curved LED Wall — a horizontal video or screenshot mapped
   onto the inner concave surface of a large curved LED wall. Designed to
   look like a cinematic virtual-production stage display.

   Visual stack (back → front)
     1. CSS background gradient on <crazygl-stage> (or transparent).
     2. Canvas (Three.js): curved LED wall (cylinder, inner surface) with a
        custom ShaderMaterial doing cover-fit sampling + emissive + LED
        pixel-grid overlay + a soft vertical vignette baked into the
        shader. Below the wall, a flipped/dimmed copy of the same media
        sits on the floor plane as a cheap planar reflection.
     3. <crazygl-content> with the hero copy.

   Physics statement
     - Curved wall: CylinderGeometry with `openEnded=true`, `thetaStart` /
       `thetaLength` chosen so the arc is centered on +Z and the camera
       faces the INNER concave surface (`side: BackSide`).
     - Wall shader: cover-fit UV remap so the media keeps its native
       aspect (like CSS object-fit: cover), emissive output gated by the
       texture, plus an LED-pixel grid built from `fract(uv*scale)` and a
       smooth vignette ramp on the top/bottom rows.
     - Floor reflection: a horizontal PlaneGeometry on the floor sampling
       a vertically-flipped version of the same media at low opacity.
       depthWrite:false, transparent:true so the wall renders cleanly
       through it.
     - HDRI flash defense: the scene uses no HDRI at all (the wall is its
       own light source via emissive). `scene.background = null` always,
       so the page's CSS gradient shows through the canvas border.
     - Motion: static camera + pointer-driven parallax (smoothed exponential
       lerp). No autonomous rotation by default (skill: "Default to static
       + parallax, not autonomous rotation").

   Coordinate spaces
     world   — three.js world units. Wall radius ~9, height ~5.
     uv      — wall surface UVs. uv.x runs along the arc, uv.y is vertical.
     u_input — wrapper pointer 0..1 (top-left origin).
   ───────────────────────────────────────────────────────────────────────── */

const LedWallStage = React.lazy(() => import('./LedWallStage'));

function LedWallHero(props: HeroComponentProps) {
	const {
		size,
		input,
		seed,
		reducedMotion,
		rootRef,
		// Media
		wallMedia = 'https://crazygl.com/samples/nature4.avif',
		mediaOffsetX = 0,
		mediaOffsetY = 0,
		screenZ = 0,
		// Wall
		wallCurvature = 100,
		wallRadius = 9,
		wallHeight = 7,
		wallEmissive = 1.5,
		pixelGridStrength = 0.06,
		pixelDensity = 200,
		// Atmosphere
		studioLightWarmth = 0.4,
		floorReflection = 0.3,
		vignetteStrength = 0.6,
		transparentBackground = false,
		bgColor = '#02040a',
		// Motion
		parallaxStrength = 0.5,
	} = props as any;

	const content = useContent(props);
	const [mounted, setMounted] = React.useState(false);
	React.useEffect(() => setMounted(true), []);

	useHeroReady(props);

	// Background: a radial gradient over the user-picked color, OR transparent.
	const stageBg = React.useMemo(() => {
		if (transparentBackground) return 'transparent';
		// Slightly lighter inner stop so the stage doesn't read as a flat
		// sheet around the wall edges.
		return `radial-gradient(ellipse at 50% 60%, ${shade(bgColor, 1.45)} 0%, ${bgColor} 55%, ${shade(bgColor, 0.55)} 100%)`;
	}, [bgColor, transparentBackground]);

	return (
		<>
			<crazygl-stage
				style={
					{
						position: 'absolute',
						inset: 0,
						zIndex: 0,
						overflow: 'hidden',
						background: stageBg,
					} as React.CSSProperties
				}
			>
				{mounted ? (
					<React.Suspense fallback={null}>
						<LedWallStage
							rootRef={rootRef}
							size={size}
							input={input}
							seed={seed}
							reducedMotion={reducedMotion}
							wallMedia={wallMedia}
							mediaOffsetX={mediaOffsetX}
							mediaOffsetY={mediaOffsetY}
							screenZ={screenZ}
							wallCurvature={wallCurvature}
							wallRadius={wallRadius}
							wallHeight={wallHeight}
							wallEmissive={wallEmissive}
							pixelGridStrength={pixelGridStrength}
							pixelDensity={pixelDensity}
							studioLightWarmth={studioLightWarmth}
							floorReflection={floorReflection}
							vignetteStrength={vignetteStrength}
							parallaxStrength={parallaxStrength}
						/>
					</React.Suspense>
				) : null}
			</crazygl-stage>
			<crazygl-content
				style={
					{
						position: 'absolute',
						inset: 0,
						display: 'flex',
						alignItems: 'center',
						zIndex: 1,
						pointerEvents: 'none',
					} as React.CSSProperties
				}
			>
				<div className="crazygl-led-wall-content">{content.node}</div>
			</crazygl-content>
		</>
	);
}

/* Multiply a hex color's RGB channels by `factor` and re-emit as rgb().
   factor < 1 darkens, factor > 1 lightens. Clamped to [0,255]. */
function shade(hex: string, factor: number): string {
	const h = hex.replace('#', '');
	const full = h.length === 3 ? h.split('').map((c) => c + c).join('') : h;
	const n = parseInt(full, 16) | 0;
	const bump = factor > 1 ? 6 : 0;
	const r = Math.max(0, Math.min(255, Math.round(((n >> 16) & 255) * factor + bump)));
	const g = Math.max(0, Math.min(255, Math.round(((n >> 8) & 255) * factor + bump)));
	const b = Math.max(0, Math.min(255, Math.round((n & 255) * factor + bump)));
	return `rgb(${r}, ${g}, ${b})`;
}

export { metadata };
export default function LedWall(props: any) {
	return <CrazyGLWrapper hero={LedWallHero} metadata={metadata as any} {...props} />;
}
