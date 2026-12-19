import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { Footer, Positioning } from './Notices';
import { ATRIBUCION, AVISOS, ESTACIONES, POSICIONAMIENTO } from './texts';

describe('textos del producto', () => {
  it('usa exactamente el posicionamiento y la atribución canónicos', () => {
    expect(POSICIONAMIENTO).toBe(
      'Monitoreo de tendencia del río Cauca con datos abiertos oficiales. Construimos el sistema completo de alertas y lo demostramos con simulación, listo para conectarse a fuentes de mayor frecuencia.',
    );
    expect(ATRIBUCION).toBe(
      'Instituto de Hidrología, Meteorología y Estudios Ambientales (IDEAM), datos abiertos en datos.gov.co, licencia CC BY-SA 4.0. Datos crudos, no validados.',
    );
  });

  it('renderiza posicionamiento, atribución y avisos', () => {
    const html = renderToStaticMarkup(
      <>
        <Positioning />
        <Footer />
      </>,
    ).replaceAll('&quot;', '"');
    expect(html).toContain(POSICIONAMIENTO);
    expect(html).toContain(ATRIBUCION);
    expect(html).toContain(ESTACIONES);
    for (const a of AVISOS) expect(html).toContain(a);
    expect(html).toContain('hasta ~24 h de retraso');
    expect(html).toContain('No son oficiales');
    expect(html).toContain('no reemplaza los avisos oficiales');
    expect(html).toContain('No cubre el río Tuluá');
    expect(html).toContain('sobre el río Cauca');
  });
});
