import { ATRIBUCION, AVISOS, ESTACIONES, POSICIONAMIENTO } from './texts';

export function Positioning() {
  return <p className="posicionamiento">{POSICIONAMIENTO}</p>;
}

export function Footer() {
  return (
    <footer className="avisos">
      <h2>Avisos importantes</h2>
      <ul>
        {AVISOS.map((a) => (
          <li key={a}>{a}</li>
        ))}
      </ul>
      <p>{ESTACIONES}</p>
      <p>{ATRIBUCION}</p>
    </footer>
  );
}
