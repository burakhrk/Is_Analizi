// İş Analizi Form Dönüştürücü: JSON'ları toplu yükler, her kişinin formunu ayrı PDF / Word olarak indirir.
// Analiz panelinden bağımsızdır; veriyi tarayıcıda saklamaz. Ortak kod: questions.js, storage.js
// (varsayilanlariUygula, kayitDosyaAdi), word-export.js (isAnaliziWordBlob), print.js (kayitYazdirmaHtml).
(function () {
    "use strict";
    const $ = (id) => document.getElementById(id);
    let kayitlar = [];
    let mesgul = false;

    const esc = (m) => String(m ?? "").replace(/[&<>"']/g, (h) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[h]);
    const bugun = () => new Date().toISOString().slice(0, 10);
    const tarihTR = (t) => { const p = String(t || "").split("-"); return p.length === 3 ? `${p[2]}.${p[1]}.${p[0]}` : String(t || "-"); };
    const sirala = (a, b) => String(a.cevaplar.personel_ismi || "").localeCompare(String(b.cevaplar.personel_ismi || ""), "tr");

    function mesaj(metin, uyari = false) {
        const el = $("mesaj");
        el.textContent = metin;
        el.classList.toggle("uyari", uyari);
        el.classList.remove("gizli");
    }

    // ---- JSON okuma: tek kayıt, kayıt dizisi (çok kişilik yedek) ya da eski şema ----
    function kayitHazirla(ham) {
        if (!ham || typeof ham !== "object" || Array.isArray(ham)) return null;
        const cevapVar = ham.cevaplar && typeof ham.cevaplar === "object";
        if (!cevapVar && !ham.gorusulenAd) return null;
        const c = varsayilanlariUygula(cevapVar ? ham.cevaplar : {});
        const eski = { gorusulenAd: "personel_ismi", pozisyon: "unvan_pozisyon", departman: "departman", gorusmeci: "gorusmeci" };
        Object.entries(eski).forEach(([a, b]) => { if (ham[a] && !String(c[b] ?? "").trim()) c[b] = ham[a]; });
        const form_tarihi = ham.form_tarihi || ham.tarih || "";
        return {
            id: typeof ham.id === "string" && ham.id ? ham.id : `${c.personel_ismi || ""}|${form_tarihi}`,
            form_tarihi,
            durum: ham.durum === "tamamlandi" ? "tamamlandi" : "taslak",
            guncellenme: ham.guncellenmeTarihi || "",
            cevaplar: c
        };
    }

    async function dosyalariYukle(dosyalar) {
        const jsonlar = [...dosyalar].filter((f) => /\.json$/i.test(f.name));
        if (!jsonlar.length) { mesaj("Seçilenler arasında JSON dosyası yok.", true); return; }
        const harita = new Map(kayitlar.map((k) => [k.id, k]));
        const hatali = [];
        let eklenen = 0, guncellenen = 0;
        for (const f of jsonlar) {
            let veri;
            try { veri = JSON.parse(await f.text()); } catch (e) { hatali.push(f.name); continue; }
            let gecerli = 0;
            for (const ham of Array.isArray(veri) ? veri : [veri]) {
                const k = kayitHazirla(ham);
                if (!k) continue;
                gecerli++;
                const mevcut = harita.get(k.id);
                if (mevcut && mevcut.guncellenme > k.guncellenme) continue; // aynı kişinin eski sürümü
                if (mevcut) guncellenen++; else eklenen++;
                harita.set(k.id, k);
            }
            if (!gecerli) hatali.push(f.name);
        }
        kayitlar = [...harita.values()].sort(sirala);
        const parca = [`${jsonlar.length} dosya okundu: ${eklenen} kişi eklendi${guncellenen ? `, ${guncellenen} kişi güncellendi` : ""}.`];
        if (hatali.length) parca.push(`Form verisi bulunamayan dosyalar: ${hatali.join(", ")}.`);
        mesaj(parca.join(" "), hatali.length > 0);
        ciz();
    }

    // ---- liste ----
    function ciz() {
        $("listeKart").classList.toggle("gizli", !kayitlar.length);
        const ara = $("arama").value.trim().toLocaleLowerCase("tr-TR");
        const gorunen = kayitlar.filter((k) => !ara || [k.cevaplar.personel_ismi, k.cevaplar.unvan_pozisyon, k.cevaplar.bolum, k.cevaplar.departman]
            .some((v) => String(v ?? "").toLocaleLowerCase("tr-TR").includes(ara)));
        $("listeBaslik").textContent = `Kişiler (${kayitlar.length}${ara ? `, ${gorunen.length} gösteriliyor` : ""})`;
        $("liste").innerHTML = gorunen.map((k) => {
            const c = k.cevaplar;
            const bolum = [c.bolum, c.departman].map((v) => String(v ?? "").trim()).filter(Boolean);
            return `<tr>
                <td><strong>${esc(c.personel_ismi || "(isimsiz)")}</strong></td>
                <td class="gizlenebilir">${esc(c.unvan_pozisyon || "-")}</td>
                <td class="gizlenebilir">${esc([...new Set(bolum)].join(" / ") || "-")}</td>
                <td class="gizlenebilir">${esc(tarihTR(k.form_tarihi))}</td>
                <td class="gizlenebilir"><span class="rozet${k.durum === "tamamlandi" ? "" : " taslak"}">${k.durum === "tamamlandi" ? "Tamamlandı" : "Taslak"}</span></td>
                <td class="islem"><button class="kucuk" type="button" data-pdf="${esc(k.id)}">PDF</button><button class="kucuk" type="button" data-word="${esc(k.id)}">Word</button></td>
            </tr>`;
        }).join("") || `<tr><td colspan="6" class="not">Aramaya uyan kişi yok.</td></tr>`;
        document.querySelectorAll("#listeKart button").forEach((b) => { b.disabled = mesgul; });
    }

    // ---- PDF: yazdırma görünümü html2canvas ile çizilir, jsPDF ile A4 sayfalara bölünür ----
    async function pdfVerisi(kayit) {
        const sahne = document.createElement("div");
        sahne.className = "pdf-sahne";
        sahne.innerHTML = kayitYazdirmaHtml({ form_tarihi: kayit.form_tarihi, cevaplar: kayit.cevaplar }, { gorevDetay: true });
        document.body.appendChild(sahne);
        try {
            const W = sahne.offsetWidth, toplam = sahne.scrollHeight;
            const genislikMm = 186, yukseklikMm = 273; // A4, 12 mm kenar boşluğu
            const sayfaH = Math.floor((W * yukseklikMm) / genislikMm);
            const ust = sahne.getBoundingClientRect().top;
            // Sayfa sonları soru, görev detayı ve tablo satırı sınırlarına denk getirilir
            const sinirlar = [...sahne.querySelectorAll("h2, .pv-item, .pv-gorev-detay, .pv-gorev-detay li, tbody tr:not(:first-child)")]
                .map((el) => el.getBoundingClientRect().top - ust).filter((t) => t > 0).sort((a, b) => a - b);
            const olcek = 1.5;
            const tuval = await html2canvas(sahne, { scale: olcek, backgroundColor: "#ffffff", logging: false, windowWidth: W, scrollX: 0, scrollY: 0 });
            const pdf = new window.jspdf.jsPDF({ unit: "mm", format: "a4", compress: true });
            let bas = 0, sayfa = 0;
            while (bas < toplam - 1) {
                let son = bas + sayfaH;
                if (son < toplam) {
                    const aday = sinirlar.filter((t) => t > bas + sayfaH * 0.3 && t <= son);
                    if (aday.length) son = aday.at(-1);
                } else son = toplam;
                const parca = document.createElement("canvas");
                parca.width = tuval.width;
                parca.height = Math.max(1, Math.ceil((son - bas) * olcek));
                parca.getContext("2d").drawImage(tuval, 0, Math.floor(bas * olcek), tuval.width, parca.height, 0, 0, tuval.width, parca.height);
                if (sayfa) pdf.addPage();
                pdf.addImage(parca.toDataURL("image/jpeg", 0.72), "JPEG", 12, 12, genislikMm, ((son - bas) * genislikMm) / W);
                bas = son;
                sayfa++;
            }
            const n = pdf.getNumberOfPages();
            for (let i = 1; i <= n; i++) { pdf.setPage(i); pdf.setFontSize(8); pdf.setTextColor(120); pdf.text(`${i} / ${n}`, 198, 290, { align: "right" }); }
            return pdf.output("blob");
        } finally {
            sahne.remove();
        }
    }

    const dosyaAdi = (k, uzanti) => kayitDosyaAdi({ form_tarihi: k.form_tarihi, cevaplar: k.cevaplar }).replace(/\.json$/, uzanti);
    const wordBlob = (k) => isAnaliziWordBlob({ form_tarihi: k.form_tarihi, cevaplar: k.cevaplar });

    async function isle(fn) {
        if (mesgul) return;
        mesgul = true;
        ciz();
        try { await fn(); } catch (e) { console.error(e); mesaj(`İşlem tamamlanamadı: ${e.message}`, true); } finally { mesgul = false; ciz(); }
    }

    function tekIndir(id, tur) {
        const k = kayitlar.find((x) => x.id === id);
        if (!k) return;
        isle(async () => {
            mesaj(`${k.cevaplar.personel_ismi || "Form"} için ${tur === "pdf" ? "PDF" : "Word"} hazırlanıyor…`);
            await new Promise((r) => setTimeout(r, 30));
            if (tur === "pdf") saveAs(await pdfVerisi(k), dosyaAdi(k, ".pdf"));
            else saveAs(await wordBlob(k), dosyaAdi(k, ".docx"));
            mesaj(`${k.cevaplar.personel_ismi || "Form"}: ${tur === "pdf" ? "PDF" : "Word"} indirildi.`);
        });
    }

    function topluIndir(tur) {
        if (!kayitlar.length) return;
        isle(async () => {
            const zip = new PizZip();
            const adlar = new Set();
            const hatali = [];
            for (let i = 0; i < kayitlar.length; i++) {
                const k = kayitlar[i];
                mesaj(`${tur === "pdf" ? "PDF" : "Word"} hazırlanıyor: ${i + 1} / ${kayitlar.length} (${k.cevaplar.personel_ismi || "isimsiz"})`);
                await new Promise((r) => setTimeout(r, 0));
                const uzanti = tur === "pdf" ? ".pdf" : ".docx";
                let ad = dosyaAdi(k, "");
                for (let j = 2; adlar.has(ad); j++) ad = `${dosyaAdi(k, "")}-${j}`;
                adlar.add(ad);
                try {
                    const blob = tur === "pdf" ? await pdfVerisi(k) : await wordBlob(k);
                    zip.file(ad + uzanti, await blob.arrayBuffer());
                } catch (e) {
                    console.error(e);
                    hatali.push(k.cevaplar.personel_ismi || ad);
                }
            }
            const n = kayitlar.length - hatali.length;
            saveAs(zip.generate({ type: "blob", mimeType: "application/zip" }), `is-analizi-formlari-${tur === "pdf" ? "pdf" : "word"}-${n}-kisi-${bugun()}.zip`);
            mesaj(`${n} kişinin formu ayrı ${tur === "pdf" ? "PDF" : "Word"} dosyası olarak tek zip içinde indirildi.${hatali.length ? ` Hazırlanamayan: ${hatali.join(", ")}.` : ""}`, hatali.length > 0);
        });
    }

    // ---- olaylar ----
    $("dosyaSecBtn").addEventListener("click", () => $("dosyaInput").click());
    $("klasorSecBtn").addEventListener("click", () => $("klasorInput").click());
    ["dosyaInput", "klasorInput"].forEach((id) => $(id).addEventListener("change", async (e) => {
        await dosyalariYukle(e.target.files);
        e.target.value = "";
    }));
    $("liste").addEventListener("click", (e) => {
        const pdf = e.target.closest("[data-pdf]");
        if (pdf) { tekIndir(pdf.dataset.pdf, "pdf"); return; }
        const word = e.target.closest("[data-word]");
        if (word) tekIndir(word.dataset.word, "word");
    });
    $("topluPdfBtn").addEventListener("click", () => topluIndir("pdf"));
    $("topluWordBtn").addEventListener("click", () => topluIndir("word"));
    $("temizleBtn").addEventListener("click", () => { kayitlar = []; $("mesaj").classList.add("gizli"); ciz(); });
    $("arama").addEventListener("input", ciz);

    // Sürükle-bırak: dosyalar ve klasörler (alt klasörler dahil)
    const alan = $("birakma");
    async function girdiDosyalari(girdi) {
        if (girdi.isFile) return [await new Promise((r, h) => girdi.file(r, h))];
        if (!girdi.isDirectory) return [];
        const okuyucu = girdi.createReader();
        const hepsi = [];
        for (;;) {
            const parti = await new Promise((r, h) => okuyucu.readEntries(r, h));
            if (!parti.length) break;
            hepsi.push(...parti);
        }
        return (await Promise.all(hepsi.map(girdiDosyalari))).flat();
    }
    ["dragenter", "dragover"].forEach((t) => document.addEventListener(t, (e) => { e.preventDefault(); alan.classList.add("uzerinde"); }));
    ["dragleave", "drop"].forEach((t) => document.addEventListener(t, (e) => { e.preventDefault(); if (t === "drop" || !e.relatedTarget) alan.classList.remove("uzerinde"); }));
    document.addEventListener("drop", async (e) => {
        const ogeler = [...(e.dataTransfer?.items || [])].map((i) => i.webkitGetAsEntry?.()).filter(Boolean);
        const dosyalar = ogeler.length ? (await Promise.all(ogeler.map(girdiDosyalari))).flat() : [...(e.dataTransfer?.files || [])];
        await dosyalariYukle(dosyalar);
    });
})();
