// <selectedcontent>: mostra a opção escolhida dentro do botão de um <select> com appearance: base-select.
import "react";

declare module "react" {
  namespace JSX {
    interface IntrinsicElements {
      selectedcontent: React.DetailedHTMLProps<React.HTMLAttributes<HTMLElement>, HTMLElement>;
    }
  }
}
