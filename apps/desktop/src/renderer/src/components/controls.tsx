import type { ReactNode } from "react";

// Controles pequenos das telas de configuração: escolha entre opções e liga/desliga com explicação.

/** Escolha entre poucas opções, lado a lado. */
export function Segmented<T extends string>({ value, options, onChange, label }: { value: T; options: Array<[T, string]>; onChange(v: T): void; label: string }) {
  return (
    <div className="segmented secv-seg" role="radiogroup" aria-label={label} style={{ gridTemplateColumns: `repeat(${options.length}, auto)` }}>
      {options.map(([id, text]) => (
        <button key={id} type="button" role="radio" aria-checked={value === id} className={value === id ? "on" : undefined} onClick={() => value !== id && onChange(id)}>
          {text}
        </button>
      ))}
    </div>
  );
}

/** Liga/desliga com o nome e uma explicação embaixo. */
export function Toggle({ label, hint, checked, onChange, disabled, children }: { label: string; hint: string; checked: boolean; onChange(v: boolean): void; disabled?: boolean; children?: ReactNode }) {
  return (
    <label className="secv-toggle">
      <span className="secv-toggle-text">
        <strong>{label}</strong>
        <span className="field-hint">{hint}</span>
        {children}
      </span>
      <input type="checkbox" role="switch" className="switch" checked={checked} disabled={disabled} onChange={(e) => onChange(e.target.checked)} />
    </label>
  );
}

/**
 * O que aparece no seletor fechado: a opção escolhida, com reticências quando não cabe. Vai como primeiro filho de
 * todo <select> (o Chromium copia a opção para o <selectedcontent>; sem isso o texto não encolhe).
 */
export function SelectValue() {
  return (
    <button type="button" className="sel-value">
      <selectedcontent />
    </button>
  );
}
