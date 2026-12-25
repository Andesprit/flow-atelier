import { useId } from "react";

/** The mark of Flow Atelier: a flow that splits and joins again, with an island in the middle. */
export function Logo({ className }: { className?: string }) {
  const id = useId();
  return (
    <svg viewBox="4 4 56 56" aria-hidden="true" className={className}>
      <mask id={id}>
        <rect width="64" height="64" fill="#fff" />
        <path d="M32-4V10C32 23 18 21 18 32S32 41 32 54V68M32 10C32 23 46 21 46 32S32 41 32 54" fill="none" stroke="#000" strokeWidth="6" />
      </mask>
      <g mask={`url(#${id})`}>
        <rect x="4" y="4" width="56" height="56" rx="14" fill="var(--color-primary)" />
        <path d="M32 10C32 23 46 21 46 32S32 41 32 54C32 41 18 43 18 32S32 23 32 10Z" fill="var(--color-flow)" />
      </g>
    </svg>
  );
}
