// Resmi IsAnaliziForm şablonunu (assets/IsAnaliziForm-template.docx) kayıt
// verisiyle doldurup birebir formatlı .docx indirir (PizZip + docxtemplater).
const WORD_SABLON_YOLU = "assets/IsAnaliziForm-template.docx?v=4";

// Cevap kutularının satır sayıları (orijinal formdaki kutu boyları).
const KUTU_SATIR = {
    mevcut_yetkiler: 6, gereken_yetkiler: 8, egitim: 5, lisans_sertifikalar: 4,
    diger_bilgi_beceri: 6, araclar: 4, yeni_deneyim: 9, yetkinlik_suresi: 9,
    kompleks_ornekler: 17, gelistirilen_metotlar: 8, politika_prosedur: 11,
    yonetim_sorumlulugu: 11, harici_isler: 8
};

// Kutu tablosunun şablon satırını cevap sayısı kadar çoğaltır.
// (docxtemplater tek hücreli satır döngüsünü satır yerine metin olarak
// birleştirir; bu yüzden satırlar burada, çizgileriyle birlikte kopyalanır.)
// Her kopyadaki {{#id}}{{satir}}{{/id}} -> {{id_0}}, {{id_1}}, ...
function kutuSatirlariniCogalt(xmlStr, id, degerler) {
    const kalip = `{{#${id}}}{{satir}}{{/${id}}}`;
    const idx = xmlStr.indexOf(`{{#${id}}}`);
    if (idx === -1 || !xmlStr.includes(kalip)) {
        throw new Error(`Şablon satırı bulunamadı: ${id}`);
    }
    const trBasMatches = [...xmlStr.slice(0, idx).matchAll(/<w:tr[\s>]/g)];
    if (!trBasMatches.length) {
        throw new Error(`Şablon satırı bulunamadı: ${id}`);
    }
    const trBas = trBasMatches[trBasMatches.length - 1].index;
    const trSon = xmlStr.indexOf("</w:tr>", idx) + "</w:tr>".length;
    const sablon = xmlStr.slice(trBas, trSon);
    const kopyalar = degerler.map((v, i) => sablon.split(kalip).join(`{{${id}_${i}}}`));
    return xmlStr.slice(0, trBas) + kopyalar.join("") + xmlStr.slice(trSon);
}

function soruTaniminiBul(id) {
    for (const bolum of IS_ANALIZI_SORULARI) {
        for (const soru of bolum.sorular) {
            if (soru.id === id) return soru;
        }
    }
    return null;
}

function xMi(deger) {
    return Array.isArray(deger) ? (deger.includes("X") ? "X" : "") : (deger === "X" ? "X" : "");
}

function listeMetni(deger) {
    if (Array.isArray(deger)) return deger.join("\n");
    return String(deger ?? "");
}

function siddetSlug(deger) {
    const d = String(deger || "").toLocaleLowerCase("tr-TR");
    if (d.startsWith("düşük") || d.startsWith("dusuk")) return "dusuk";
    if (d.startsWith("orta")) return "orta";
    if (d.startsWith("yüksek") || d.startsWith("yuksek")) return "yuksek";
    return "";
}

function tarihFormatlaTR(tarih) {
    if (!tarih) return "";
    const p = String(tarih).split("-");
    if (p.length === 3) return `${p[2]}.${p[1]}.${p[0]}`;
    return String(tarih);
}

function dosyaAdiOlustur(kayit) {
    const ad = (kayit.cevaplar?.personel_ismi || "is-analizi")
        .toLocaleLowerCase("tr-TR")
        .replaceAll("ı", "i").replaceAll("ğ", "g").replaceAll("ü", "u")
        .replaceAll("ş", "s").replaceAll("ö", "o").replaceAll("ç", "c")
        .replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "");
    return `${ad || "is-analizi"}-${kayit.form_tarihi || new Date().toISOString().slice(0, 10)}.docx`;
}

function wordVerisiniHazirla(kayit) {
    const c = varsayilanlariUygula(kayit.cevaplar || {});
    // Cevap gelmeyen alanlarda formun orijinal yazma çizgisi kalır (CIZGI).
    const CIZGI = "___";
    const data = { form_tarihi: tarihFormatlaTR(kayit.form_tarihi) || "____/____/_______" };

    // 1) Skaler + liste + secim: doğrudan
    IS_ANALIZI_SORULARI.forEach((bolum) => {
        bolum.sorular.forEach((soru) => {
            const v = c[soru.id];
            if (soru.tip === "liste") data[soru.id] = listeMetni(v);
            else if (soru.tip === "tablo" || soru.tip === "onay") return; // aşağıda özel
            else data[soru.id] = String(v ?? "");
        });
    });

    // Tarih görünümlü metin alanları: YYYY-MM-DD yazıldıysa TR formata çevir
    ["imza_tarih"].forEach((alan) => {
        if (/^\d{4}-\d{2}-\d{2}/.test(data[alan] || "")) {
            data[alan] = tarihFormatlaTR(data[alan]);
        }
    });

    // 1b) Cevap kutuları: metin satırlara bölünür (kutuSatirlariniCogalt her
    // satırı kendi çizgisine yerleştirir; kutu orijinal boyuna tamamlanır).
    Object.entries(KUTU_SATIR).forEach(([id, sayi]) => {
        const v = c[id];
        const ham = Array.isArray(v) ? v.join("\n") : String(v ?? "");
        const satirlar = ham.split("\n");
        while (satirlar.length && satirlar[satirlar.length - 1].trim() === "") satirlar.pop();
        while (satirlar.length < sayi) satirlar.push("");
        data[id] = satirlar;
    });

    // 2) Yetkiler: her seçenek ayrı X kutusu
    const yetkiler = Array.isArray(c.yetkiler) ? c.yetkiler : [];
    (soruTaniminiBul("yetkiler")?.secenekler || []).forEach((s) => {
        data[s.deger] = yetkiler.includes(s.deger) ? "X" : "";
    });
    // "Diğer" açıklaması yalnızca kutu işaretliyse çıkar (entegre davranış)
    if (!yetkiler.includes("y_diger")) {
        data.y_diger_aciklama = "";
    }

    // 3) Ortam x Faktör matrisi (kartezyen X)
    const ortamlar = Array.isArray(c.ortamlar) ? c.ortamlar : [];
    const matris = (Array.isArray(c.ortam_faktor) ? c.ortam_faktor : [])
        .filter((h) => ortamlar.includes(h.split(":")[0]));
    (soruTaniminiBul("ortamlar")?.secenekler || []).forEach((o) => {
        (soruTaniminiBul("ortam_faktor")?.secenekler || []).forEach((f) => {
            data[`m_${o.deger}_${f.deger}`] = matris.includes(`${o.deger}:${f.deger}`) ? "X" : "";
        });
        // Satır etiketi: faktörü işaretlenmeyen ortam da Word'de görünsün
        data[`o_${o.deger}`] = ortamlar.includes(o.deger) ? "X " : "";
    });
    // "Diğer" açıklamaları yalnızca kutu işaretliyse çıkar
    if (!ortamlar.includes("diger")) {
        data.ortam_diger_aciklama = "";
    }
    if (!matris.some((h) => h.endsWith(":diger"))) {
        data.faktor_diger_aciklama = "";
    }

    // 4) Risk satırları: "Var" yoksa veya "Yok" seçildiyse şiddet/sıklık X'i çıkmaz.
    //    (kaza satırında Var-sorusu yok; yalnızca seçimler belirler.)
    [["kaza", null, c.risk_kaza_siddet, c.risk_kaza_siklik],
     ["trafik", c.risk_trafik_var, c.risk_trafik_siddet, c.risk_trafik_siklik],
     ["meslek", c.risk_meslek_var, c.risk_meslek_siddet, c.risk_meslek_siklik]
    ].forEach(([ad, varDeger, siddet, siklik]) => {
        const varMi = varDeger == null
            ? true
            : (Array.isArray(varDeger) ? varDeger.includes("X") : !!varDeger);
        const yokMu = !varMi || siddet === "Yok" || siklik === "Yok";
        data[`r_${ad}_yok`] = yokMu ? "X" : "";
        ["dusuk", "orta", "yuksek"].forEach((lvl) => {
            data[`r_${ad}_s_${lvl}`] = !yokMu && siddetSlug(siddet) === lvl ? "X" : "";
            data[`r_${ad}_f_${lvl}`] = !yokMu && siddetSlug(siklik) === lvl ? "X" : "";
        });
    });

    // 5) Evet/Hayır kutuları (8.3 bilgi, 9.1 liderlik)
    data.b_evet = c.bilgi_gelis === "Evet" ? "X" : CIZGI;
    data.b_hayir = c.bilgi_gelis === "Hayır" ? "X" : CIZGI;
    data.l_evet = c.liderlik_var === "Evet" ? "X" : CIZGI;
    data.l_hayir = c.liderlik_var === "Hayır" ? "X" : CIZGI;

    // 5b) 9.3 toplam: doğrudan + dolaylı. Sayı yoksa formdaki boş çizgi kalır.
    const raporlayan = [c.dogrudan_sayi, c.dolayli_sayi].map(sayiyaCevir).filter((n) => !Number.isNaN(n));
    data.personel_toplam = raporlayan.length
        ? `${raporlayan.reduce((a, b) => a + b, 0)} `
        : "______________";
    data.dogrudan_sayi = data.dogrudan_sayi.trim() || CIZGI;
    data.dolayli_sayi = data.dolayli_sayi.trim() || CIZGI;
    data.memnuniyet = data.memnuniyet ? `(İşaretlenen: ${data.memnuniyet})` : "";

    // 6) Tablolar: döngü dizileri (Word tablosu satır sayısı kadar büyür).
    //    Boş tabloya tek boş satır konur ki başlık yalnız kalmasın.
    IS_ANALIZI_SORULARI.forEach((bolum) => {
        bolum.sorular.forEach((soru) => {
            if (soru.tip !== "tablo") return;
            const satirlar = Array.isArray(c[soru.id]) ? c[soru.id] : [];
            const dizin = satirlar.length ? satirlar : [{}];
            data[soru.id] = dizin.map((satir) => {
                const s = {};
                soru.sutunlar.forEach((sutun) => {
                    const v = satir[sutun.id];
                    s[sutun.id] = sutun.tip === "onay" ? xMi(v) : String(v ?? "");
                });
                return s;
            });
        });
    });

    // 2.1: Word'deki "% harcanan zaman" hücresine dakika ve hesaplanan yüzde yazılır.
    gorevYuzdeleri(c.gorevler, c.haftalik_gun).yuzdeler.forEach((yuzde, i) => {
        data.gorevler[i].yuzde = gorevSureMetni(c.gorevler[i].yuzde, yuzde);
    });

    return data;
}

function sayiyaCevir(deger) {
    if (deger == null) return NaN;
    let s = String(deger).trim();
    if (!s) return NaN;
    s = s.replace(/%/g, "").trim();
    if (!s) return NaN;
    s = s.replace(/\s+/g, "").replace(/,/g, ".");
    const eslesme = s.match(/-?\d+(\.\d+)?/);
    if (!eslesme) return NaN;
    const n = parseFloat(eslesme[0]);
    return Number.isFinite(n) ? n : NaN;
}

// 2.1: "yuzde" alanında dakika saklanır. Aylık süre = dakika × adet × ayda kaç kez,
// yüzde = aylık süre / toplam aylık süre. Ay 4 hafta; 5 günlük haftada 20, 6 günlükte 24 gün.
// Adet boşsa 1 sayılır. Dakika yalnızca düz sayı (veya "30 dk") olabilir: "2 saat" gibi bir
// yazı dakika sanılmaz. Hesaplanamayan görev hata vermez: toplama girmez, yüzdesi null kalır.
function gorevDakika(deger) {
    const eslesme = String(deger ?? "").trim().match(/^(\d+(?:[.,]\d+)?)\s*(?:dk|dakika)?$/i);
    return eslesme ? parseFloat(eslesme[1].replace(",", ".")) : NaN;
}

const SAYI_YAZI = { bir: "1", iki: "2", uc: "3", dort: "4", bes: "5", alti: "6", on: "10" };
function siklikNormal(metin) {
    return String(metin ?? "").toLocaleLowerCase("tr-TR")
        .replace(/[ığüşöç]/g, (h) => ({ ı: "i", ğ: "g", ü: "u", ş: "s", ö: "o", ç: "c" })[h])
        .replace(/\b(bir|iki|uc|dort|bes|alti|on)\b/g, (k) => SAYI_YAZI[k]);
}

// "Haftalık", "ayda 3", "2 haftada 1", "90 günde", "6 aylık" -> ayda kaç kez; okunamazsa null.
function siklikAylikCarpan(metin, aylikGun) {
    const s = siklikNormal(metin);
    const ayda = { gun: aylikGun, hafta: 4, ay: 1, yil: 1 / 12 };
    const sayi = (t) => parseFloat(String(t).replace(",", "."));
    const EK = "(?:da|de|ta|te|lik|luk)";
    // "haftada 3" (öncesinde sayı yoksa): birim başına adet
    const birimBasi = s.match(new RegExp(`(?<!\\d\\s*)\\b(gun|hafta|ay|yil)${EK}?\\s+(\\d+(?:[.,]\\d+)?)`));
    if (birimBasi) return ayda[birimBasi[1]] * sayi(birimBasi[2]);
    // "2 haftada 1", "3 ayda", "90 günde": N birimde bir
    const aralik = s.match(new RegExp(`(\\d+(?:[.,]\\d+)?)\\s*(gun|hafta|ay|yil)${EK}?\\b\\s*(\\d+(?:[.,]\\d+)?)?`));
    if (aralik) {
        const n = sayi(aralik[1]);
        if (!n) return null;
        // Haftadan kısa gün aralıkları iş günüdür ("2 günde 1"); daha uzunlar takvim günü
        // ("15 günde 1" = ayda 2, "90 günde" = 3 ayda bir)
        const taban = aralik[2] === "gun" && n >= 7 ? 30 : ayda[aralik[2]];
        return (taban / n) * (aralik[3] ? sayi(aralik[3]) : 1);
    }
    // "Günlük", "Haftalık", "Ayda", "yıllık", "her gün"
    const tek = s.match(new RegExp(`\\b(gun|hafta|ay|yil)${EK}?\\b`));
    return tek ? ayda[tek[1]] : null;
}

// Ayda kaç kez: önce yazılı sıklık, yoksa Günlük sütunundaki işaret (X vb.) her iş günü demektir.
function gorevAylikCarpan(g, aylikGun) {
    for (const sutun of [g.gunluk, g.belirli, g.duzensiz]) {
        const carpan = siklikAylikCarpan(sutun, aylikGun);
        if (carpan != null) return carpan;
    }
    return String(g.gunluk ?? "").trim() ? aylikGun : null;
}

function gorevYuzdeleri(gorevler, haftalikGun) {
    const aylikGun = String(haftalikGun ?? "").trim() === "6" ? 24 : 20;
    const sureler = (Array.isArray(gorevler) ? gorevler : []).map((g) => {
        const dakika = gorevDakika(g.yuzde);
        const carpan = gorevAylikCarpan(g, aylikGun);
        if (Number.isNaN(dakika) || carpan == null) return null;
        const adet = sayiyaCevir(g.adet);
        return dakika * (Number.isNaN(adet) ? 1 : adet) * carpan;
    });
    const toplam = sureler.reduce((a, b) => a + (b || 0), 0);
    return { toplam, sureler, yuzdeler: sureler.map((s) => (s == null || !toplam ? null : (s / toplam) * 100)) };
}

function yuzdeMetni(yuzde) {
    return `%${yuzde.toFixed(1).replace(".", ",")}`;
}

// Word ve PDF hücresi: "450 dk (%16,6)"; yüzde yoksa "450 dk", dakika sayı değilse yazıldığı gibi
function gorevSureMetni(dakika, yuzde) {
    const dk = gorevDakika(dakika);
    if (Number.isNaN(dk)) return String(dakika ?? "");
    const metin = `${String(dk).replace(".", ",")} dk`;
    return yuzde == null ? metin : `${metin} (${yuzdeMetni(yuzde)})`;
}

// Sadece uyarı amaçlı ön kontrol (engelleme yok, Word formatına dokunmaz).
// form.js ve app.js'teki tekli "Word" butonları bunu kullanır.
function wordOnKontrolUyarilari(kayit) {
    const uyarilar = [];
    const c = (kayit && kayit.cevaplar) || {};

    const eksikler = [];
    if (!String(c.personel_ismi || "").trim()) eksikler.push("Personel İsmi");
    if (!String(c.unvan_pozisyon || "").trim()) eksikler.push("Ünvan / Pozisyon");
    if (!String(c.rol_amaci || "").trim()) eksikler.push("Görevin genel amacı");
    if (!String((kayit && kayit.form_tarihi) || "").trim()) eksikler.push("Form Tarihi");
    if (eksikler.length) uyarilar.push("Eksik: " + eksikler.join(", "));

    const toplamKontrol = (etiket, degerler) => {
        const ham = degerler.map(sayiyaCevir);
        if (ham.every((n) => Number.isNaN(n))) return;
        const toplam = ham.reduce((a, b) => a + (Number.isNaN(b) ? 0 : b), 0);
        if (Math.abs(toplam - 100) > 0.01) {
            uyarilar.push(`${etiket} toplamı %${Math.round(toplam * 100) / 100} (beklenen %100)`);
        }
    };

    // 2.1 denetlenmez: yüzdeler aylık süreden hesaplanır, toplam her zaman %100'dür.
    toplamKontrol("4.5 Çalışma ortamı", [c.yuzde_masa, c.yuzde_bolumler, c.yuzde_mobil]);
    toplamKontrol("Ağırlıklı çaba", [c.caba_zihinsel_yuzde, c.caba_fiziksel_yuzde]);

    // "Var" denen ama seviyesi seçilmeyen risk satırı Word'de işaretsiz kalır.
    const riskEksik = [
        ["İş kazası", true, c.risk_kaza_siddet, c.risk_kaza_siklik],
        ["Trafik kazası", Array.isArray(c.risk_trafik_var) && c.risk_trafik_var.includes("X"), c.risk_trafik_siddet, c.risk_trafik_siklik],
        ["Meslek hastalığı", Array.isArray(c.risk_meslek_var) && c.risk_meslek_var.includes("X"), c.risk_meslek_siddet, c.risk_meslek_siklik]
    ].filter(([, varMi, siddet, siklik]) => varMi && siddet !== "Yok" && siklik !== "Yok" && (!siddet || !siklik))
        .map(([ad]) => ad);
    if (riskEksik.length) uyarilar.push(`Risk şiddeti/sıklığı seçilmedi: ${riskEksik.join(", ")}`);

    return uyarilar;
}

// Cevap paragraflarına 1.5 satır aralığı uygular.
// Yalnızca {{yer tutucu}} içeren paragraflar değişir; soru metni,
// kalınlık ve diğer biçimler aynen korunur.
function cevapSatirAraligiUygula(xmlStr) {
    return xmlStr.replace(/<w:p[\s>][\s\S]*?<\/w:p>/g, (paragraf) => {
        if (!paragraf.includes('{{')) return paragraf;
        const pprRe = /<w:pPr[\s>][\s\S]*?<\/w:pPr>/;
        const m = paragraf.match(pprRe);
        if (!m) {
            return paragraf.replace(/<w:p(?:\s[^<>]*)?>/, (acilis) => acilis + '<w:pPr><w:spacing w:line="360" w:lineRule="auto"/></w:pPr>');
        }
        let ppr = m[0];
        const spacingRe = /<w:spacing\b[^>]*\/>/;
        const sm = ppr.match(spacingRe);
        if (sm) {
            const etiket = sm[0]
                .replace(/\s+w:line="[^"]*"/, '')
                .replace(/\s+w:lineRule="[^"]*"/, '')
                .replace(/\/>$/, ' w:line="360" w:lineRule="auto"/>');
            ppr = ppr.replace(spacingRe, () => etiket);
        } else {
            const etiket = '<w:spacing w:line="360" w:lineRule="auto"/>';
            const baglanc = ppr.search(/<w:ind[\s>]|<w:jc[\s>]|<w:rPr[\s>]/);
            ppr = baglanc >= 0
                ? ppr.slice(0, baglanc) + etiket + ppr.slice(baglanc)
                : ppr.replace(/<\/w:pPr>$/, () => etiket + '</w:pPr>');
        }
        return paragraf.replace(pprRe, () => ppr);
    });
}

// Şablon: tek dosyalık dönüştürücüde sayfaya gömülü (window.WORD_SABLON_B64), diğer sayfalarda dosyadan okunur
async function wordSablonuOku() {
    if (typeof window !== "undefined" && window.WORD_SABLON_B64) {
        const ham = atob(window.WORD_SABLON_B64);
        const bayt = new Uint8Array(ham.length);
        for (let i = 0; i < ham.length; i++) bayt[i] = ham.charCodeAt(i);
        return bayt.buffer;
    }
    const yanit = await fetch(WORD_SABLON_YOLU);
    if (!yanit.ok) throw new Error(`Şablon yüklenemedi (${WORD_SABLON_YOLU})`);
    return yanit.arrayBuffer();
}

// Doldurulmuş .docx'i Blob olarak verir (toplu zip için); isAnaliziWordAktar bunu indirir
async function isAnaliziWordBlob(kayit) {
    const buf = await wordSablonuOku();

    const zip = new PizZip(buf);
    const veri = wordVerisiniHazirla(kayit);
    let xmlStr = zip.file("word/document.xml").asText();
    Object.keys(KUTU_SATIR).forEach((id) => {
        const degerler = veri[id];
        delete veri[id];
        xmlStr = kutuSatirlariniCogalt(xmlStr, id, degerler);
        degerler.forEach((v, i) => { veri[`${id}_${i}`] = v; });
    });
    xmlStr = cevapSatirAraligiUygula(xmlStr);
    zip.file("word/document.xml", xmlStr);
    const doc = new docxtemplater(zip, {
        paragraphLoop: true,
        linebreaks: true,
        delimiters: { start: "{{", end: "}}" },
        nullGetter: () => ""
    });
    doc.render(veri);

    return doc.getZip().generate({
        type: "blob",
        mimeType: "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
        compression: "DEFLATE"
    });
}

async function isAnaliziWordAktar(kayit) {
    const blob = await isAnaliziWordBlob(kayit);
    const dosyaAdi = dosyaAdiOlustur(kayit);
    if (typeof saveAs === "function") {
        saveAs(blob, dosyaAdi);
    } else {
        const link = document.createElement("a");
        link.href = URL.createObjectURL(blob);
        link.download = dosyaAdi;
        link.click();
        URL.revokeObjectURL(link.href);
    }
}
