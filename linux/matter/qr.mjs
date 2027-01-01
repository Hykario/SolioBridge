import {QrCode} from "@matter/main/types";

// matter.js renders the standard Matter QR as two rows per terminal line.
// The block glyphs are the white areas. Send only the 21×21 dark modules
// to the dashboard, which adds a four-module quiet zone at display time.
export function pairingMatrix(payload) {
  const rows = QrCode.get(payload).split("\n").slice(1, 12);
  return rows.flatMap(row => {
    const cells = [...row.slice(1, -1)];
    return [cells.map(c => "▄\u2800".includes(c) ? "1" : "0").join(""),
      cells.map(c => "▀\u2800".includes(c) ? "1" : "0").join("")];
  }).slice(0, 21).join("");
}
