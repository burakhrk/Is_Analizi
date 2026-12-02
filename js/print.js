// Yazdırma görünümü: kayıt verisini form bölümleriyle birlikte sade HTML'e
// çevirir; tarayıcının "PDF olarak kaydet" hedefiyle PDF alınır.
function printMetni(deger) {
    return String(deger ?? "")
        .replaceAll("&", "&amp;")
        .replaceAll("<", "&lt;")
        .replaceAll(">", "&gt;")
        .replaceAll('"', "&quot;");
}

function printOnayEtiketleri(soru) {
    return (soru.secenekler || []).map((s) => typeof s === "string"
        ? { deger: s, etiket: s }
        : s);
}

function printCevapHtml(soru, cevap, cevaplar) {
    if (soru.tip === "liste") {
        const satirlar = Array.isArray(cevap) ? cevap : [];
        if (!satirlar.length) return `<p class="pv-empty">-</p>`;
        return `<ul class="pv-list">${satirlar.map((s) => `<li>${printMetni(s)}</li>`).join("")}</ul>`;
    }
    if (soru.tip === "onay") {
        const secili = Array.isArray(cevap) ? cevap : [];
        const etiketler = printOnayEtiketleri(soru)
            .filter((s) => secili.includes(s.deger))
            .map((s) => s.etiket);
        if (!etiketler.length) return `<p class="pv-empty">-</p>`;
        return `<p>${printMetni(etiketler.join("; "))}</p>`;
    }
    if (soru.tip === "matris") {
        const secili = Array.isArray(cevap) ? cevap : [];
        const satirlar = printOnayEtiketleri(soruTaniminiBul(soru.satirKaynak))
            .filter((o) => (cevaplar[soru.satirKaynak] || []).includes(o.deger))
            .map((o) => ({ o, f: printOnayEtiketleri(soru).filter((s) => secili.includes(`${o.deger}:${s.deger}`)) }));
        if (!satirlar.length) return `<p class="pv-empty">-</p>`;
        return `<ul class="pv-list">${satirlar.map((x) => `<li>${printMetni(x.o.etiket)}${x.f.length ? `: ${printMetni(x.f.map((s) => s.etiket).join(", "))}` : ""}</li>`).join("")}</ul>`;
    }
    if (soru.tip === "tablo") {
        const satirlar = Array.isArray(cevap) ? cevap : [];
        if (!satirlar.length) return `<p class="pv-empty">-</p>`;
        const gorevYuzde = soru.id === "gorevler" ? gorevYuzdeleri(satirlar, cevaplar.haftalik_gun).yuzdeler : [];
        const hucre = (sutun, v) => {
            const deger = sutun.tip === "onay"
                ? ((Array.isArray(v) ? v.includes("X") : v === "X") ? "X" : "")
                : String(v ?? "");
            return `<td>${printMetni(deger)}</td>`;
        };
        return `<table class="pv-table"><thead><tr>` +
            soru.sutunlar.map((s) => `<th>${printMetni(s.baslik)}</th>`).join("") +
            `</tr></thead><tbody>` +
            satirlar.map((satir, i) => `<tr>${soru.sutunlar.map((s) => hucre(s, soru.id === "gorevler" && s.id === "yuzde" ? gorevSureMetni(satir[s.id], gorevYuzde[i]) : satir[s.id])).join("")}</tr>`).join("") +
            `</tbody></table>`;
    }
    const metin = String(cevap ?? "").trim();
    if (!metin) return `<p class="pv-empty">-</p>`;
    return `<p>${printMetni(metin)}</p>`;
}

// Görev satırlarının açılır detayları (d_*): formda ilgili bölümlere kopyalanır; analiz panelinin PDF'lerinde
// eksik kalmasın diye görev bazında da yazılır (secenek.gorevDetay)
const PV_DETAY_GRUPLARI = [
    ["d_gelen", "Gelen belge / talimat", [["belge", "Belge"], ["bolum", "Geldiği bölüm"], ["islem", "Yapılan işlem"], ["siklik", "Sıklık"], ["sure", "Süre"]]],
    ["d_giden", "Giden belge / talimat", [["belge", "Belge"], ["yer", "Gönderildiği yer / amaç"], ["siklik", "Sıklık"], ["sure", "Süre"]]],
    ["d_girdi24", "Girdi (2.4)", [["tanim", "Girdi"], ["birim", "Sağlayan birim"]]],
    ["d_girdi27", "Kullanılan girdi (2.7)", [["tanim", "Girdi"]]],
    ["d_sistem", "Sistem (2.6)", [["tanim", "Sistem"]]],
    ["d_cikti", "Çıktı (2.5)", [["tanim", "Çıktı"], ["yer", "Gittiği yer"]]],
    ["d_iskontrol", "Yaptığı kontrol", [["tur", "Kontrol / onay türü"], ["siklik", "Sıklık"], ["sure", "Süre"]]],
    ["d_kontrol", "Kontrol / onay (3.6)", [["is", "Yapılan iş"], ["amac", "Kontrol amacı"], ["kontrol", "Kontrol"], ["paraf", "Paraf"], ["imza", "İmza"], ["makam", "Makam onay"]]]
];

function printGorevDetayHtml(gorevler) {
    const bloklar = (Array.isArray(gorevler) ? gorevler : []).map((g, i) => {
        const satirlar = [];
        if (String(g?.d_kontrol_var ?? "").trim()) satirlar.push(`<li><strong>İşi kontrol ediliyor mu:</strong> ${printMetni(g.d_kontrol_var)}</li>`);
        PV_DETAY_GRUPLARI.forEach(([alan, ad, alanlar]) => (Array.isArray(g?.[alan]) ? g[alan] : []).forEach((o) => {
            const parca = alanlar.filter(([f]) => String(o?.[f] ?? "").trim()).map(([f, fa]) => `${fa}: ${String(o[f]).trim()}`);
            if (parca.length) satirlar.push(`<li><strong>${printMetni(ad)}:</strong> ${printMetni(parca.join(" · "))}</li>`);
        }));
        return satirlar.length ? `<div class="pv-gorev-detay"><p><strong>${i + 1}. ${printMetni(String(g?.gorev ?? "").trim() || "(görev adı yok)")}</strong></p><ul class="pv-list">${satirlar.join("")}</ul></div>` : "";
    }).join("");
    return bloklar ? `<div class="pv-item pv-detay-blok"><h3>2.1. Görev detayları (görev bazında)</h3>${bloklar}</div>` : "";
}

function kayitYazdirmaHtml(kayit, secenek = {}) {
    const c = varsayilanlariUygula(kayit.cevaplar || {});
    const baslik = c.personel_ismi || "İsimsiz Kayıt";
    return `
        <h1>İş / Görev Analizi</h1>
        <p class="pv-meta">${printMetni(baslik)} · ${printMetni(c.unvan_pozisyon || "")} · Form Tarihi: ${printMetni(tarihFormatlaTR(kayit.form_tarihi))}</p>
        ${IS_ANALIZI_SORULARI.map((bolum) => `
            <h2>${printMetni(bolum.baslik)}</h2>
            ${bolum.sorular.map((soru) => `
                <div class="pv-item">
                    <h3>${printMetni(soru.etiket)}</h3>
                    ${printCevapHtml(soru, c[soru.id], c)}
                </div>${secenek.gorevDetay && soru.id === "gorevler" ? printGorevDetayHtml(c.gorevler) : ""}`).join("")}
        `).join("")}`;
}

function kayitYazdir(kayit, secenek = {}) {
    kayitlariYazdir([kayit], kayitDosyaAdi(kayit).replace(/\.json$/, ""), secenek);
}

// Birden çok kayıt: her biri yeni sayfada; tarayıcının "PDF olarak kaydet" hedefiyle tek PDF olur
function kayitlariYazdir(kayitlar, baslik, secenek = {}) {
    const kok = document.getElementById("printRoot");
    if (!kok) {
        alert("Yazdırma alanı bulunamadı.");
        return;
    }
    kok.innerHTML = kayitlar.map((k, i) => `<section class="pv-kayit"${i ? ' style="page-break-before: always; break-before: page;"' : ""}>${kayitYazdirmaHtml(k, secenek)}</section>`).join("");
    const eskiBaslik = document.title;
    document.title = baslik;
    window.addEventListener("afterprint", () => { document.title = eskiBaslik; }, { once: true });
    window.print();
}
