import * as React from 'react';
interface StageProps {
    rootRef: React.RefObject<HTMLElement | null>;
    size: {
        width: number;
        height: number;
        dpr: number;
    };
    input: {
        x: number;
        y: number;
        active: boolean;
    };
    seed: number;
    reducedMotion: boolean;
    wallMedia: string;
    mediaOffsetX: number;
    mediaOffsetY: number;
    screenZ: number;
    wallCurvature: number;
    wallRadius: number;
    wallHeight: number;
    wallEmissive: number;
    pixelGridStrength: number;
    pixelDensity: number;
    studioLightWarmth: number;
    floorReflection: number;
    vignetteStrength: number;
    parallaxStrength: number;
}
export default function LedWallStage(props: StageProps): import("react/jsx-runtime").JSX.Element;
export {};
