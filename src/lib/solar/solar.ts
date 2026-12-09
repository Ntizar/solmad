// Posición solar — implementación propia (NOAA Solar Calculator), sin dependencias.
//
// Una sola convención en todo el paquete:
//   · azimut en GRADOS desde el NORTE, sentido horario (norte=0, este=90, sur=180).
//   · altitud en GRADOS sobre el horizonte (negativo = bajo el horizonte).
//   · la entrada es SIEMPRE un instante UTC (Date). La zona horaria no entra aquí:
//     quien quiera "13:00 en Madrid" construye el Date con su offset y punto.
//     Esto es lo que evita el bug clásico de getHours() y los cambios de hora.

export interface SunPosition {
  /** grados desde el norte, 0..360 */
  azimuthDeg: number;
  /** grados sobre el horizonte, -90..90 */
  altitudeDeg: number;
  /** declinación solar, grados (útil para depurar) */
  declinationDeg: number;
}

const RAD = Math.PI / 180;
const DEG = 180 / Math.PI;

const clamp = (v: number, a: number, b: number) => (v < a ? a : v > b ? b : v);

function julianDay(utc: Date): number {
  return utc.getTime() / 86400000 + 2440587.5;
}

/** Posición del sol para un instante UTC y un punto. Precisión ~0,01°. */
export function sunPosition(utc: Date, lat: number, lng: number): SunPosition {
  const T = (julianDay(utc) - 2451545) / 36525; // siglos julianos desde J2000.0

  const L0 = (280.46646 + T * (36000.76983 + T * 0.0003032)) % 360; // longitud media
  const M = 357.52911 + T * (35999.05029 - 0.0001537 * T); // anomalía media
  const e = 0.016708634 - T * (0.000042037 + 0.0000001267 * T); // excentricidad
  const Mr = M * RAD;
  const C = Math.sin(Mr) * (1.914602 - T * (0.004817 + 0.000014 * T))
    + Math.sin(2 * Mr) * (0.019993 - 0.000101 * T)
    + Math.sin(3 * Mr) * 0.000289;
  const trueLong = L0 + C;
  const omega = 125.04 - 1934.136 * T;
  const lambda = trueLong - 0.00569 - 0.00478 * Math.sin(omega * RAD);

  const eps0 = 23 + (26 + (21.448 - T * (46.815 + T * (0.00059 - T * 0.001813))) / 60) / 60;
  const eps = eps0 + 0.00256 * Math.cos(omega * RAD);

  const sinDec = Math.sin(eps * RAD) * Math.sin(lambda * RAD);
  const declination = Math.asin(clamp(sinDec, -1, 1));

  // ecuación del tiempo (minutos)
  const y = Math.tan((eps / 2) * RAD) ** 2;
  const L0r = L0 * RAD;
  const eot = 4 * DEG * (
    y * Math.sin(2 * L0r)
    - 2 * e * Math.sin(Mr)
    + 4 * e * y * Math.sin(Mr) * Math.cos(2 * L0r)
    - 0.5 * y * y * Math.sin(4 * L0r)
    - 1.25 * e * e * Math.sin(2 * Mr)
  );

  const minutesUtc = utc.getUTCHours() * 60 + utc.getUTCMinutes() + utc.getUTCSeconds() / 60
    + utc.getUTCMilliseconds() / 60000;
  const trueSolarTime = (minutesUtc + eot + 4 * lng + 1440) % 1440;
  const hourAngle = (trueSolarTime / 4 - 180) * RAD;

  const latR = lat * RAD;
  const cosZenith = clamp(
    Math.sin(latR) * Math.sin(declination) + Math.cos(latR) * Math.cos(declination) * Math.cos(hourAngle),
    -1, 1
  );
  const altitude = Math.asin(cosZenith);

  // azimut desde el norte, horario
  const denom = Math.cos(altitude) * Math.cos(latR);
  let azimuth: number;
  if (Math.abs(denom) < 1e-9) {
    azimuth = 0; // cenit: indefinido, fijamos 0
  } else {
    const cosA = clamp((Math.sin(declination) - Math.sin(altitude) * Math.sin(latR)) / denom, -1, 1);
    const A = Math.acos(cosA) * DEG; // 0..180 desde el norte
    azimuth = hourAngle < 0 ? A : 360 - A; // mañana al este, tarde al oeste
  }

  return {
    azimuthDeg: (azimuth + 360) % 360,
    altitudeDeg: altitude * DEG,
    declinationDeg: declination * DEG,
  };
}

/** Vector unitario hacia el sol en un plano local: x=este, y=norte, z=arriba. */
export function sunVector(p: SunPosition): { x: number; y: number; z: number } {
  const az = p.azimuthDeg * RAD;
  const alt = p.altitudeDeg * RAD;
  return {
    x: Math.sin(az) * Math.cos(alt),
    y: Math.cos(az) * Math.cos(alt),
    z: Math.sin(alt),
  };
}

/** Hora solar verdadera en minutos (0..1440) — para depurar y para el reloj solar. */
export function trueSolarMinutes(utc: Date, lng: number): number {
  const minutesUtc = utc.getUTCHours() * 60 + utc.getUTCMinutes() + utc.getUTCSeconds() / 60;
  return (minutesUtc + 4 * lng + 1440) % 1440;
}
