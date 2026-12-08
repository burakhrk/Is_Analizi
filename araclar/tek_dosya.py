"""Dönüştürücüyü tek, taşınabilir HTML dosyasına paketler.

donusturucu.html içindeki tüm <script src> dosyaları ve Word şablonu (base64) sayfaya gömülür.
Çıktı (dist/is-analizi-donusturucu.html) başka bir bilgisayarda çift tıklanarak, internetsiz açılır.

Kullanım:  python araclar/tek_dosya.py
"""
import base64
import pathlib
import re

KOK = pathlib.Path(__file__).resolve().parent.parent
KAYNAK = KOK / "donusturucu.html"
SABLON = KOK / "assets" / "IsAnaliziForm-template.docx"
CIKTI = KOK / "dist" / "is-analizi-donusturucu.html"


def gom(m: re.Match) -> str:
    yol = KOK / m.group(1).split("?")[0]
    kod = yol.read_text(encoding="utf-8")
    # Gömülen kodda "</script" geçerse etiketi erken kapatmasın
    kod = re.sub(r"</(script)", r"<\\/\1", kod, flags=re.IGNORECASE)
    ek = ""
    if yol.name == "word-export.js":
        ek = f"<script>window.WORD_SABLON_B64 = \"{base64.b64encode(SABLON.read_bytes()).decode()}\";</script>\n    "
    return f"{ek}<script>/* {m.group(1).split('?')[0]} */\n{kod}\n</script>"


def main() -> None:
    html = KAYNAK.read_text(encoding="utf-8")
    beklenen = len(re.findall(r'<script src="([^"]+)"></script>', html))
    html, adet = re.subn(r'<script src="([^"]+)"></script>', gom, html)
    if adet != beklenen or not adet:
        raise SystemExit("Betikler gömülemedi")
    CIKTI.parent.mkdir(exist_ok=True)
    CIKTI.write_text(html, encoding="utf-8", newline="\n")
    print(f"{adet} betik gömüldü -> {CIKTI.relative_to(KOK)} ({CIKTI.stat().st_size // 1024} KB)")


if __name__ == "__main__":
    main()
