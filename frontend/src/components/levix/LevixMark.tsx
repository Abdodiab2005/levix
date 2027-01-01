import { useId } from "react";
import "./levix-mark.css";

export type LevixMarkState =
  "still" | "intro" | "idle" | "typing" | "loading" | "success" | "error" | "notify" | "offline";

interface LevixMarkProps {
  /** Changing it starts that state's motion. */
  state?: LevixMarkState;
  size?: number;
  /** Translated name. Leave it out when nearby text already says it. */
  label?: string;
  className?: string;
}

/** The approved Levix mark with its motions. Loops: typing, loading, offline. The rest play and stop. */
export function LevixMark({ state = "still", size = 48, label, className }: LevixMarkProps) {
  const id = useId().replace(/[^a-zA-Z0-9]/g, "");
  const g = `url(#${id}g)`;
  return (
    <svg
      viewBox="0 0 100 100"
      width={size}
      height={size}
      fill="none"
      strokeLinecap="round"
      strokeLinejoin="round"
      className={className ? `levix-mark ${className}` : "levix-mark"}
      data-state={state}
      role={label ? "img" : undefined}
      aria-label={label}
      aria-hidden={label ? undefined : true}
    >
      <defs>
        <linearGradient
          id={`${id}g`}
          x1="15"
          y1="86"
          x2="87"
          y2="14"
          gradientUnits="userSpaceOnUse"
        >
          <stop className="lxm-a" />
          <stop className="lxm-b" offset=".55" />
          <stop className="lxm-c" offset="1" />
        </linearGradient>
        <mask id={`${id}m`} maskUnits="userSpaceOnUse" x="-10" y="-10" width="120" height="120">
          <rect x="-10" y="-10" width="120" height="120" fill="white" />
          <circle className="lxm-hole" cx="75" cy="74" r="21.5" fill="black" />
        </mask>
      </defs>
      <g className="lxm-all">
        <path
          className="lxm-p1"
          strokeDasharray="13.37 40.11"
          d="M81 22.5A40 40 0 0 1 87.6 34"
          stroke={g}
          strokeWidth="4.5"
        />
        <path
          className="lxm-p2"
          strokeDasharray="16.94 50.82"
          d="M88.5 15.5A50 50 0 0 1 97 30"
          stroke={g}
          strokeWidth="4.5"
        />
        <g className="lxm-dw" mask={`url(#${id}m)`}>
          <path
            className="lxm-draw"
            strokeDasharray="230.23 690.69"
            d="M26.5 69.3A33 33 0 1 1 42.5 74.9L24 87Z"
            stroke={g}
            strokeWidth="9"
          />
        </g>
        <path
          className="lxm-bub"
          d="M80.794 53.295A37.5 37.5 0 1 0 21.669 71.327L19.544 86.371A4.5 4.5 0 0 0 26.463 90.766L43.727 79.475A37.5 37.5 0 0 0 53.959 78.42A21.5 21.5 0 0 1 54.084 69.023A28.5 28.5 0 0 1 42.846 70.413A4.5 4.5 0 0 0 40.037 71.134L29.844 77.801L30.956 69.929A4.5 4.5 0 0 0 29.028 65.577A28.5 28.5 0 1 1 71.408 52.802A21.5 21.5 0 0 1 80.794 53.295Z"
          fill={g}
        />
        <g className="lxm-face">
          <g className="lxm-eL">
            <circle className="lxm-iL" cx="33.5" cy="39.5" r="5.2" fill={g} />
          </g>
          <g className="lxm-eR">
            <circle className="lxm-iR" cx="56.5" cy="39.5" r="5.2" fill={g} />
          </g>
          <g className="lxm-eM">
            <circle className="lxm-iM" cx="45" cy="43" r="5.2" fill={g} />
          </g>
          <path
            className="lxm-hL"
            d="M27.9 41.6C29.8 35.6 37.2 35.6 39.1 41.6"
            stroke={g}
            strokeWidth="5"
          />
          <path
            className="lxm-hR"
            d="M50.9 41.6C52.8 35.6 60.2 35.6 62.1 41.6"
            stroke={g}
            strokeWidth="5"
          />
          <g className="lxm-sm">
            <path
              className="lxm-sd"
              strokeDasharray="18.74 56.22"
              d="M37 51.5C41 57 49 57 53 51.5"
              stroke={g}
              strokeWidth="5"
            />
          </g>
        </g>
        <g className="lxm-xg">
          <g className="lxm-l1">
            <path
              className="lxm-d1"
              strokeDasharray="29.75 89.25"
              d="M64.5 63.5L85.5 84.5"
              stroke={g}
              strokeWidth="10"
            />
            <g className="lxm-ok">
              <path
                className="lxm-d1"
                strokeDasharray="29.75 89.25"
                d="M64.5 63.5L85.5 84.5"
                stroke="var(--ok)"
                strokeWidth="10"
              />
            </g>
            <g className="lxm-no">
              <path
                className="lxm-d1"
                strokeDasharray="29.75 89.25"
                d="M64.5 63.5L85.5 84.5"
                stroke="var(--danger)"
                strokeWidth="10"
              />
            </g>
          </g>
          <g className="lxm-l2">
            <path
              className="lxm-d2"
              strokeDasharray="29.75 89.25"
              d="M85.5 63.5L64.5 84.5"
              stroke={g}
              strokeWidth="10"
            />
            <g className="lxm-ok">
              <path
                className="lxm-d2"
                strokeDasharray="29.75 89.25"
                d="M85.5 63.5L64.5 84.5"
                stroke="var(--ok)"
                strokeWidth="10"
              />
            </g>
            <g className="lxm-no">
              <path
                className="lxm-d2"
                strokeDasharray="29.75 89.25"
                d="M85.5 63.5L64.5 84.5"
                stroke="var(--danger)"
                strokeWidth="10"
              />
            </g>
          </g>
        </g>
        <path
          className="lxm-sp"
          strokeDasharray="6.5 20"
          d="M94 57L99 52"
          stroke="var(--ok)"
          strokeWidth="4"
        />
        <path
          className="lxm-sp"
          strokeDasharray="6.5 20"
          d="M76.5 54.5V48"
          stroke="var(--ok)"
          strokeWidth="4"
        />
        <path
          className="lxm-sp"
          strokeDasharray="6.5 20"
          d="M98.5 74H105"
          stroke="var(--ok)"
          strokeWidth="4"
        />
      </g>
    </svg>
  );
}
