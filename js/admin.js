// Analiz paneli: yerelden toplu JSON yükleyip kişi ve soru bazlı inceleme.
// Görüşme panelinden ayrıdır: veriler bu tarayıcının IndexedDB'sinde ayrı bir depoda
// tutulur, görüşme kayıtlarına (localStorage) hiç yazılmaz. Ad eşleme sözlüğü
// localStorage'da kendi anahtarında durur.
(function () {
    "use strict";

    const DB_ADI = "is_analizi_analiz";
    const DEPO = "kayitlar";
    const FILTRE_ALANLARI = [
        { id: "departman", ad: "Departman" },
        { id: "bolum", ad: "Bölüm" },
        { id: "unvan_pozisyon", ad: "Ünvan" },
        { id: "gorusmeci", ad: "Görüşmeci" },
        { id: "vardiya", ad: "Vardiya" },
        { id: "durum", ad: "Durum" }
    ];
    const KISI_SUTUNLARI = [
        { id: "ad", ad: "Personel" },
        { id: "unvan_pozisyon", ad: "Ünvan" },
        { id: "bolum", ad: "Bölüm" },
        { id: "departman", ad: "Departman" },
        { id: "gorusmeci", ad: "Görüşmeci" },
        { id: "vardiya", ad: "Vardiya" },
        { id: "form_tarihi", ad: "Form tarihi" },
        { id: "durum", ad: "Durum" },
        { id: "gorev", ad: "Görev", sayi: true },
        { id: "doluluk", ad: "Doluluk", sayi: true }
    ];
    const SORULAR = IS_ANALIZI_SORULARI.flatMap((b) => b.sorular.map((s) => ({ ...s, bolumBaslik: b.baslik })));

    let kayitlar = [];
    let dbKullanilabilir = true;
    const durum = {
        arama: "",
        filtre: Object.fromEntries(FILTRE_ALANLARI.map((f) => [f.id, ""])),
        sekme: "kisiler",
        soruId: "",
        bosGizle: true,
        secilenDeger: null,
        sirala: { alan: "ad", yon: 1 },
        detayId: null,
        gorevAra: "",
        gorevGrupla: true,
        kaliteTur: null,
        altSekme: {},
        analizCsv: {},
        tanimSecim: null,
        degerSecim: null,
        agacGorunum: "sema",
        duzenle: false,
        sozlukAlan: "departman",
        sureEsasi: "olcekli",
        iseAlimGrup: "unvan",
        iseAlimSecim: null,
        perfSecim: null,
        iklimAnonim: false,
        orgSorunlu: true,
        tabloDuzen: false,
        duzenTaslak: {},
        duzenSecili: new Set(),
        tamamlamaEsik: 1
    };

    const $ = (id) => document.getElementById(id);
    const esc = (s) => String(s ?? "").replaceAll("&", "&amp;").replaceAll("<", "&lt;")
        .replaceAll(">", "&gt;").replaceAll('"', "&quot;").replaceAll("'", "&#039;");
    const kucuk = (s) => String(s ?? "").toLocaleLowerCase("tr-TR");
    const karsilastir = (a, b) => String(a ?? "").localeCompare(String(b ?? ""), "tr", { numeric: true });

    // ---- IndexedDB ----
    function dbAc() {
        return new Promise((tamam, hata) => {
            const istek = indexedDB.open(DB_ADI, 1);
            istek.onupgradeneeded = () => istek.result.createObjectStore(DEPO, { keyPath: "id" });
            istek.onsuccess = () => tamam(istek.result);
            istek.onerror = () => hata(istek.error);
        });
    }

    async function dbIslem(mod, fn) {
        const db = await dbAc();
        return new Promise((tamam, hata) => {
            const tx = db.transaction(DEPO, mod);
            const istek = fn(tx.objectStore(DEPO));
            tx.oncomplete = () => { db.close(); tamam(istek ? istek.result : undefined); };
            tx.onerror = () => { db.close(); hata(tx.error); };
        });
    }

    const dbHepsi = () => dbIslem("readonly", (st) => st.getAll());
    const dbYaz = (liste) => dbIslem("readwrite", (st) => { liste.forEach((k) => st.put(k)); });
    const dbSil = (id) => dbIslem("readwrite", (st) => st.delete(id));
    const dbTemizle = () => dbIslem("readwrite", (st) => st.clear());

    // ---- veri ----
    function bosMu(v) {
        if (v == null) return true;
        if (Array.isArray(v)) return v.length === 0;
        return String(v).trim() === "";
    }

    function secenekEtiketi(soru, deger) {
        const s = (soru.secenekler || []).find((x) => (typeof x === "string" ? x : x.deger) === deger);
        return s ? (typeof s === "string" ? s : s.etiket) : deger;
    }

    // Bir cevabın düz metin hali (arama, CSV ve sıklık için)
    function cevapMetni(soru, v, c) {
        if (bosMu(v)) return "";
        if (soru.tip === "liste") return v.join(", ");
        if (soru.tip === "onay") return v.map((d) => secenekEtiketi(soru, d)).join(", ");
        if (soru.tip === "matris") return matrisSatirlari(soru, v, c).map((x) => `${x.ortam}: ${x.faktorler.join(", ")}`).join("; ");
        if (soru.tip === "tablo") return v.map((satir) => soru.sutunlar.map((s) => tabloHucre(s, satir[s.id])).filter(Boolean).join(" | ")).join("\n");
        return String(v);
    }

    function tabloHucre(sutun, deger) {
        if (sutun.tip === "onay") return (Array.isArray(deger) ? deger.includes("X") : deger === "X") ? "X" : "";
        return String(deger ?? "").trim();
    }

    function matrisSatirlari(soru, v, c) {
        const kaynak = SORULAR.find((s) => s.id === soru.satirKaynak);
        const secili = Array.isArray(c?.[soru.satirKaynak]) ? c[soru.satirKaynak] : [];
        return (kaynak?.secenekler || []).filter((o) => secili.includes(o.deger)).map((o) => ({
            ortam: o.etiket,
            faktorler: (soru.secenekler || []).filter((f) => v.includes(`${o.deger}:${f.deger}`)).map((f) => f.etiket)
        }));
    }

    function kayitHazirla(ham, dosya) {
        if (!ham || typeof ham !== "object" || Array.isArray(ham)) return null;
        const cevapVar = ham.cevaplar && typeof ham.cevaplar === "object";
        if (!cevapVar && !ham.gorusulenAd) return null;
        const c = varsayilanlariUygula(cevapVar ? ham.cevaplar : {});
        // Eski şemadan kalan kök alanlar boş cevapları doldurur
        const eski = { gorusulenAd: "personel_ismi", pozisyon: "unvan_pozisyon", departman: "departman", gorusmeci: "gorusmeci" };
        Object.entries(eski).forEach(([a, b]) => { if (ham[a] && bosMu(c[b])) c[b] = ham[a]; });
        const formTarihi = ham.form_tarihi || ham.tarih || "";
        const id = typeof ham.id === "string" && ham.id ? ham.id : `dosya:${c.personel_ismi || ""}|${formTarihi}|${dosya}`;
        // Panel yedeğinden gelen düzeltme geçmişi (görüşme paneli bu alanları yok sayar)
        const panel = ham.panel && typeof ham.panel === "object" ? ham.panel : {};
        const duzeltmeVar = Array.isArray(panel.duzeltmeler) && panel.duzeltmeler.length && panel.orijinal && typeof panel.orijinal === "object";
        return {
            id,
            form_tarihi: formTarihi,
            durum: ham.durum === "tamamlandi" ? "tamamlandi" : "taslak",
            guncellenmeTarihi: ham.guncellenmeTarihi || "",
            ...(ham.olusturulmaTarihi ? { olusturulmaTarihi: ham.olusturulmaTarihi } : {}),
            ...(ham.sonBolum ? { sonBolum: ham.sonBolum } : {}),
            cevaplar: c,
            kaynak: typeof panel.kaynak === "string" && panel.kaynak ? panel.kaynak : dosya,
            ...(duzeltmeVar ? {
                orijinal: varsayilanlariUygula(panel.orijinal),
                ...(typeof panel.orijinalTarih === "string" ? { orijinalTarih: panel.orijinalTarih } : {}),
                ...(panel.orijinalDurum === "tamamlandi" || panel.orijinalDurum === "taslak" ? { orijinalDurum: panel.orijinalDurum } : {}),
                duzeltmeler: panel.duzeltmeler
            } : {})
        };
    }

    // Arama ve sıralama için türetilen alanlar (depoya yazılmaz)
    function turet(k) {
        const c = k.cevaplar;
        const dolu = SORULAR.filter((s) => !bosMu(c[s.id])).length;
        return {
            ...k,
            ad: c.personel_ismi || "İsimsiz",
            doluluk: Math.round((dolu / SORULAR.length) * 100),
            gorev: Array.isArray(c.gorevler) ? c.gorevler.length : 0,
            metin: kucuk([k.form_tarihi, ...SORULAR.map((s) => cevapMetni(s, c[s.id], c))].join("\n"))
        };
    }

    // Filtre ve karşılaştırmada aynı birimin farklı yazımları tek grup sayılır
    // ("İnsan Kaynakları" = "İnsan Kaynakları Departman"); görünen ad en sık yazımdır.
    const GRUPLANAN = new Set(["departman", "bolum", "unvan_pozisyon", "gorusmeci", "vardiya"]);
    let grupHaritasi = new Map();

    function grupAnahtari(deger) {
        return siklikNormal(deger).replace(/\([^)]*\)/g, " ")
            .replace(/\b(departmani|departman|bolumu|bolum|birimi|birim)\b/g, " ")
            .replace(/[^a-z0-9]+/g, " ").trim();
    }

    function grupHaritasiniKur() {
        const sayac = new Map();
        kayitlar.forEach((k) => GRUPLANAN.forEach((alan) => {
            const ham = String(k.cevaplar[alan] ?? "").trim();
            if (!ham) return;
            const anahtar = `${alan}|${grupAnahtari(ham) || kucuk(ham)}`;
            if (!sayac.has(anahtar)) sayac.set(anahtar, new Map());
            const m = sayac.get(anahtar);
            m.set(ham, (m.get(ham) || 0) + 1);
        }));
        grupHaritasi = new Map([...sayac.entries()].map(([anahtar, m]) =>
            [anahtar, [...m.entries()].sort((a, b) => b[1] - a[1] || a[0].length - b[0].length)[0][0]]));
    }

    // Ad eşleme sözlüğü: otomatik grup anahtarı -> kullanıcının belirlediği standart ad.
    // Yalnızca bu tarayıcıda tutulur; kayıtlardaki cevaplar ve Word çıktısı değişmez.
    const SOZLUK_ANAHTARI = "is_analizi_analiz_sozluk";
    const SOZLUK_ALANLARI = [
        { id: "departman", ad: "Departman" }, { id: "bolum", ad: "Bölüm" }, { id: "unvan_pozisyon", ad: "Ünvan" },
        { id: "vardiya", ad: "Vardiya" }, { id: "gorusmeci", ad: "Görüşmeci" }
    ];
    const otoAnahtar = (ham) => grupAnahtari(ham) || kucuk(ham);

    function sozlukOku() {
        try {
            const v = JSON.parse(localStorage.getItem(SOZLUK_ANAHTARI) || "{}");
            return v && typeof v === "object" && !Array.isArray(v) ? v : {};
        } catch (e) {
            return {};
        }
    }

    let sozluk = sozlukOku();

    function sozlukYaz() {
        egitimOnbellek = new WeakMap();
        try {
            localStorage.setItem(SOZLUK_ANAHTARI, JSON.stringify(sozluk));
        } catch (e) {
            mesajGoster("Sözlük tarayıcıya kaydedilemedi; sayfa kapanınca kaybolur. \"Sözlüğü indir\" ile yedekleyin.", true);
        }
    }

    function grupDegeri(k, alan) {
        if (!GRUPLANAN.has(alan)) return alanDegeri(k, alan);
        const ham = String(k.cevaplar[alan] ?? "").trim();
        if (!ham) return "";
        const anahtar = otoAnahtar(ham);
        return sozluk[alan]?.[anahtar] || grupHaritasi.get(`${alan}|${anahtar}`) || ham;
    }

    // Departman, bölüm, ünvan, vardiya ve görüşmeci her yerde standart adıyla görünür
    function alanDegeri(k, alan) {
        if (GRUPLANAN.has(alan)) return grupDegeri(k, alan);
        if (alan === "durum") return k.durum === "tamamlandi" ? "Tamamlandı" : "Taslak";
        if (alan === "ad" || alan === "doluluk" || alan === "gorev") return k[alan];
        if (alan === "form_tarihi") return k.form_tarihi;
        return String(k.cevaplar[alan] ?? "").trim();
    }

    function filtreliKayitlar() {
        const arama = kucuk(durum.arama).trim();
        return kayitlar.filter((k) => {
            if (arama && !k.metin.includes(arama)) return false;
            return FILTRE_ALANLARI.every((f) => !durum.filtre[f.id] || grupDegeri(k, f.id) === durum.filtre[f.id]);
        });
    }

    // ---- içe aktarma ----
    async function dosyalariYukle(dosyalar) {
        const jsonlar = [...dosyalar].filter((f) => /\.json$/i.test(f.name));
        if (!jsonlar.length) {
            mesajGoster("Seçilenler arasında JSON dosyası yok.", true);
            return;
        }
        const harita = new Map(kayitlar.map((k) => [k.id, k]));
        const yazilacak = [];
        const hatali = [];
        const ezilen = [];
        let eklenen = 0, guncellenen = 0, atlanan = 0;
        for (const f of jsonlar) {
            let veri;
            try {
                veri = JSON.parse(await f.text());
            } catch (e) {
                hatali.push(f.name);
                continue;
            }
            let gecerli = 0;
            for (const ham of Array.isArray(veri) ? veri : [veri]) {
                const k = kayitHazirla(ham, f.yol || f.webkitRelativePath || f.name);
                if (!k) continue;
                gecerli++;
                const mevcut = harita.get(k.id);
                // Aynı kayıt tekrar gelirse en güncel hali kalır
                if (mevcut && (mevcut.guncellenmeTarihi || "") > k.guncellenmeTarihi) { atlanan++; continue; }
                if (mevcut) guncellenen++; else eklenen++;
                if (mevcut?.duzeltmeler?.length && !k.duzeltmeler?.length) ezilen.push(mevcut.ad);
                harita.set(k.id, turet(k));
                yazilacak.push(k);
            }
            if (!gecerli) hatali.push(f.name);
        }
        kayitlar = [...harita.values()];
        if (dbKullanilabilir && yazilacak.length) {
            try {
                await dbYaz(yazilacak);
            } catch (e) {
                dbKullanilabilir = false;
            }
        }
        const parcalar = [`${jsonlar.length} dosya okundu: ${eklenen} yeni kişi, ${guncellenen} güncellendi`];
        if (atlanan) parcalar.push(`${atlanan} eski sürüm atlandı`);
        if (ezilen.length) parcalar.push(`daha yeni dosya geldiği için panel düzeltmeleri kaldırıldı: ${ezilen.join(", ")}`);
        if (hatali.length) parcalar.push(`okunamayan: ${hatali.join(", ")}`);
        if (!dbKullanilabilir) parcalar.push("tarayıcı deposu kullanılamadı, veriler sayfa kapanınca silinir");
        mesajGoster(parcalar.join(" · "), hatali.length > 0 || ezilen.length > 0 || !dbKullanilabilir);
        ciz();
    }

    function mesajGoster(metin, uyari) {
        const el = $("iceAktarMesaj");
        el.textContent = metin;
        el.classList.toggle("uyari", !!uyari);
        el.classList.remove("hidden");
    }

    // ---- çizim ----
    function ciz() {
        const varMi = kayitlar.length > 0;
        $("bosDurum").classList.toggle("hidden", varMi);
        $("panelIcerik").classList.toggle("hidden", !varMi);
        $("temizleBtn").disabled = !varMi;
        $("yedekBtn").disabled = !varMi;
        $("duzeltilenBtn").classList.toggle("hidden", !kayitlar.some((k) => k.duzeltmeler?.length));
        if (!varMi) return;
        grupHaritasiniKur();
        filtreleriCiz();
        const liste = filtreliKayitlar();
        ozetCiz(liste);
        $("filtreSayac").textContent = `${liste.length} / ${kayitlar.length} kişi`;
        const cizici = {
            kisiler: kisiTablosuCiz, soru: soruCiz, gorev: gorevHavuzuCiz,
            karsilastirma: karsilastirmaCiz, rapor: raporAgaciCiz, kalite: kaliteCiz, sozluk: sozlukCiz
        };
        if (ANALIZLER[durum.sekme]) analizSekmesiCiz(durum.sekme, liste);
        else cizici[durum.sekme](liste);
    }

    function ozetCiz(liste) {
        const farkli = (alan) => new Set(liste.map((k) => grupDegeri(k, alan)).filter(Boolean)).size;
        $("ozetKisi").textContent = liste.length;
        $("ozetDepartman").textContent = farkli("departman");
        $("ozetGorusmeci").textContent = farkli("gorusmeci");
        $("ozetDoluluk").textContent = liste.length
            ? `%${Math.round(liste.reduce((t, k) => t + k.doluluk, 0) / liste.length)}` : "-";
    }

    function filtreleriCiz() {
        const kok = $("filtreSecimleri");
        kok.innerHTML = FILTRE_ALANLARI.map((f) => {
            // Seçenekler diğer filtrelerden bağımsız, tüm kayıtlardan gelir
            const degerler = [...new Set(kayitlar.map((k) => grupDegeri(k, f.id)).filter(Boolean))].sort(karsilastir);
            const secili = durum.filtre[f.id];
            if (secili && !degerler.includes(secili)) degerler.push(secili);
            return `<label class="admin-filtre"><span>${f.ad}</span><select class="input" data-filtre="${f.id}">
                <option value="">Tümü</option>
                ${degerler.map((d) => `<option value="${esc(d)}" ${d === secili ? "selected" : ""}>${esc(d)}</option>`).join("")}
            </select></label>`;
        }).join("");
    }

    function siraliKisiler(liste) {
        const { alan, yon } = durum.sirala;
        const sayi = KISI_SUTUNLARI.find((s) => s.id === alan)?.sayi;
        return [...liste].sort((a, b) => {
            const x = alanDegeri(a, alan), y = alanDegeri(b, alan);
            return (sayi ? x - y : karsilastir(x, y)) * yon;
        });
    }

    // Aramada bağlam: terimin geçtiği ilk sorunun etiketi ve çevresindeki metin
    function isaretle(metin, terim) {
        const kucukMetin = kucuk(metin);
        let cikti = "", i = 0, j;
        while (terim && (j = kucukMetin.indexOf(terim, i)) >= 0) {
            cikti += esc(metin.slice(i, j)) + `<mark>${esc(metin.slice(j, j + terim.length))}</mark>`;
            i = j + terim.length;
        }
        return cikti + esc(metin.slice(i));
    }

    function aramaBaglami(k, terim) {
        const bulunan = [];
        SORULAR.forEach((s) => {
            const metin = cevapMetni(s, k.cevaplar[s.id], k.cevaplar).replace(/\s+/g, " ");
            const yer = kucuk(metin).indexOf(terim);
            if (yer >= 0) bulunan.push({ s, metin, yer });
        });
        if (!bulunan.length) return "";
        const { s, metin, yer } = bulunan[0];
        const bas = Math.max(0, yer - 40), son = Math.min(metin.length, yer + terim.length + 60);
        return `<div class="admin-baglam"><span class="admin-baglam-soru">${esc(kisaEtiket(s))}:</span>
            ${bas > 0 ? "…" : ""}${isaretle(metin.slice(bas, son), terim)}${son < metin.length ? "…" : ""}
            ${bulunan.length > 1 ? `<span class="admin-not">+${bulunan.length - 1} soruda daha</span>` : ""}</div>`;
    }

    function kisaEtiket(soru) {
        const e = soru.etiket.replace(/\s*\((?:Word'e yazılmaz|[^)]*için[^)]*)\)/g, "").trim();
        return e.length > 60 ? `${e.slice(0, 57)}…` : e;
    }

    function kisiTablosuCiz(liste) {
        if (durum.tabloDuzen) { kisiDuzenTablosuCiz(liste); return; }
        const terim = kucuk(durum.arama).trim();
        const { alan, yon } = durum.sirala;
        const ok = (id) => (id === alan ? (yon > 0 ? " ▲" : " ▼") : "");
        $("kisiTablo").innerHTML = `<thead><tr>${KISI_SUTUNLARI.map((s) =>
            `<th><button type="button" class="admin-sirala" data-sirala="${s.id}" aria-sort="${s.id === alan ? (yon > 0 ? "ascending" : "descending") : "none"}">${s.ad}${ok(s.id)}</button></th>`).join("")}</tr></thead>
            <tbody>${liste.length ? siraliKisiler(liste).map((k) => `<tr class="admin-satir" data-kisi="${esc(k.id)}" tabindex="0">
                ${KISI_SUTUNLARI.map((s) => {
                    const v = alanDegeri(k, s.id);
                    if (s.id === "durum") return `<td><span class="status ${k.durum === "tamamlandi" ? "done" : "draft"}">${esc(v)}</span></td>`;
                    if (s.id === "form_tarihi") return `<td>${esc(tarihFormatlaTR(v))}</td>`;
                    if (s.id === "doluluk") return `<td class="admin-sayi">%${v}</td>`;
                    if (s.id === "ad") return `<td><strong>${esc(v)}</strong> <button type="button" class="admin-kisi-link admin-duzenle-kisayol" data-duzenle-ac="${esc(k.id)}" title="Formu düzenle" aria-label="${esc(v)} formunu düzenle">✎</button>${k.duzeltmeler?.length ? ` <span class="admin-etiket" title="${k.duzeltmeler.length} alan panelde düzeltildi">düzeltildi</span>` : ""}${terim ? aramaBaglami(k, terim) : ""}</td>`;
                    const ham = GRUPLANAN.has(s.id) ? String(k.cevaplar[s.id] ?? "").trim() : v;
                    return `<td class="${s.sayi ? "admin-sayi" : ""}"${ham !== v ? ` title="Formdaki yazım: ${esc(ham)}"` : ""}>${esc(v || "-")}</td>`;
                }).join("")}</tr>`).join("") : `<tr><td colspan="${KISI_SUTUNLARI.length}" class="admin-bos-satir">Filtrelere uyan kişi yok.</td></tr>`}</tbody>`;
    }

    // ---- soru bazlı ----
    function soruSeciminiDoldur() {
        const sec = $("soruSecim");
        if (sec.options.length) return;
        sec.innerHTML = IS_ANALIZI_SORULARI.map((b) => `<optgroup label="${esc(b.baslik)}">${b.sorular.map((s) =>
            `<option value="${s.id}">${esc(s.etiket)}</option>`).join("")}</optgroup>`).join("");
        durum.soruId = durum.soruId || sec.value;
        sec.value = durum.soruId;
    }

    // Dağılım: seçim/onay seçenekleri, liste maddeleri veya kısa metinlerin sıklığı
    function listeMaddeleri(metin) {
        const parcalar = [];
        let derinlik = 0, parca = "";
        for (const h of String(metin ?? "")) {
            if (h === "(") derinlik++;
            if (h === ")") derinlik = Math.max(0, derinlik - 1);
            if ((h === "," || h === ";") && !derinlik) { parcalar.push(parca); parca = ""; } else parca += h;
        }
        parcalar.push(parca);
        return parcalar.map((p) => p.replace(/\s+/g, " ").trim()).filter(Boolean);
    }

    function dagilimHesapla(soru, liste) {
        // Her cevap anahtarı için kişi kümesi: aynı kişi bir maddeyi iki kez yazsa da bir sayılır
        const sayac = new Map();
        const ekle = (kisiId, anahtar, etiket) => {
            const m = sayac.get(anahtar) || { etiket, kisiler: new Set() };
            m.kisiler.add(kisiId);
            sayac.set(anahtar, m);
        };
        let bos = 0;
        liste.forEach((k) => {
            const v = k.cevaplar[soru.id];
            if (bosMu(v)) { bos++; return; }
            if (soru.tip === "onay") v.forEach((d) => ekle(k.id, d, secenekEtiketi(soru, d)));
            else if (soru.tip === "liste") v.flatMap(listeMaddeleri).forEach((d) => ekle(k.id, kucuk(d), d));
            else if (soru.tip === "secim") ekle(k.id, String(v), String(v));
            else ekle(k.id, kucuk(String(v).trim()), String(v).trim());
        });
        let satirlar = [...sayac.entries()].map(([anahtar, m]) => ({ anahtar, etiket: m.etiket, sayi: m.kisiler.size }));
        if (soru.tip === "secim" || soru.tip === "onay") {
            const sira = (soru.secenekler || []).map((s) => (typeof s === "string" ? s : s.deger));
            satirlar.sort((a, b) => sira.indexOf(a.anahtar) - sira.indexOf(b.anahtar));
        } else {
            satirlar.sort((a, b) => b.sayi - a.sayi || karsilastir(a.etiket, b.etiket));
        }
        return { satirlar, bos };
    }

    function dagilimGosterilirMi(soru, liste) {
        if (soru.tip === "secim" || soru.tip === "onay" || soru.tip === "liste") return true;
        if (soru.tip !== "text") return false;
        // Kısa metinler (vardiya, departman...) tekrar ediyorsa sıklık anlamlıdır
        const degerler = liste.map((k) => kucuk(String(k.cevaplar[soru.id] ?? "").trim())).filter(Boolean);
        return degerler.length > 0 && new Set(degerler).size < degerler.length;
    }

    function dagilimHtml(soru, liste) {
        const { satirlar, bos } = dagilimHesapla(soru, liste);
        if (!satirlar.length) return "";
        const gosterilen = satirlar.slice(0, 20);
        const enBuyuk = Math.max(...gosterilen.map((s) => s.sayi));
        const toplam = liste.length;
        const coklu = soru.tip === "onay" || soru.tip === "liste";
        return `<div class="admin-dagilim-kutu">
            <p class="admin-dagilim-baslik">${coklu ? "Kaç kişi işaretledi / yazdı" : "Cevap dağılımı"} <span class="admin-not">· ${toplam} kişi${bos ? `, ${bos} boş` : ""} · çubuğa tıklayıp o cevabı verenleri süzün</span></p>
            <div class="admin-dagilim">${gosterilen.map((s) => {
                const oran = toplam ? Math.round((s.sayi / toplam) * 100) : 0;
                const secili = durum.secilenDeger === s.anahtar;
                return `<button type="button" class="admin-dagilim-satir${secili ? " secili" : ""}" data-deger="${esc(s.anahtar)}" title="${esc(s.etiket)}: ${s.sayi} kişi (%${oran})">
                    <span class="admin-dagilim-etiket">${esc(s.etiket)}</span>
                    <span class="admin-dagilim-iz"><span class="admin-dagilim-bar" style="width:${(s.sayi / enBuyuk) * 100}%"></span></span>
                    <span class="admin-dagilim-sayi">${s.sayi} · %${oran}</span>
                </button>`;
            }).join("")}</div>
            ${satirlar.length > gosterilen.length ? `<p class="admin-not">En sık ${gosterilen.length} cevap gösteriliyor (toplam ${satirlar.length} farklı cevap).</p>` : ""}
        </div>`;
    }

    function matrisHtml(soru, liste) {
        const kaynak = SORULAR.find((s) => s.id === soru.satirKaynak);
        const say = (o, f) => liste.filter((k) => (k.cevaplar[soru.satirKaynak] || []).includes(o) && (k.cevaplar[soru.id] || []).includes(`${o}:${f}`)).length;
        const ortamSay = (o) => liste.filter((k) => (k.cevaplar[soru.satirKaynak] || []).includes(o)).length;
        return `<div class="table-wrap"><table class="answer-table admin-tablo admin-matris"><thead><tr><th>Ortam (seçen)</th>${soru.secenekler.map((f) => `<th>${esc(f.etiket)}</th>`).join("")}</tr></thead>
            <tbody>${kaynak.secenekler.map((o) => `<tr><th scope="row">${esc(o.etiket)} <span class="admin-not">(${ortamSay(o.deger)})</span></th>${soru.secenekler.map((f) => {
                const n = say(o.deger, f.deger);
                return `<td class="admin-sayi${n ? " dolu" : ""}">${n || ""}</td>`;
            }).join("")}</tr>`).join("")}</tbody></table></div>`;
    }

    // Soru bazlı satırlar: CSV ve tablo aynı veriden üretilir
    function soruSatirlari(soru, liste) {
        const kisiler = liste.filter((k) => {
            const v = k.cevaplar[soru.id];
            if (durum.bosGizle && bosMu(v)) return false;
            if (durum.secilenDeger == null) return true;
            if (bosMu(v)) return false;
            if (soru.tip === "onay") return v.includes(durum.secilenDeger);
            if (soru.tip === "liste") return v.some((d) => kucuk(d.trim()) === durum.secilenDeger);
            if (soru.tip === "secim") return String(v) === durum.secilenDeger;
            return kucuk(String(v).trim()) === durum.secilenDeger;
        });
        if (soru.tip === "tablo") {
            const ekSutun = soru.id === "gorevler";
            const basliklar = ["Kişi", ...soru.sutunlar.map((s) => s.baslik), ...(ekSutun ? ["Aylık dk", "Yüzde"] : [])];
            const satirlar = [];
            siraliKisiler(kisiler).forEach((k) => {
                const v = k.cevaplar[soru.id] || [];
                const hesap = ekSutun ? gorevYuzdeleri(v, k.cevaplar.haftalik_gun) : null;
                v.forEach((satir, i) => satirlar.push({
                    kisi: k,
                    hucreler: [k.ad, ...soru.sutunlar.map((s) => tabloHucre(s, satir[s.id])),
                        ...(ekSutun ? [hesap.sureler[i] == null ? "" : String(Math.round(hesap.sureler[i])),
                            hesap.yuzdeler[i] == null ? "" : yuzdeMetni(hesap.yuzdeler[i])] : [])]
                }));
            });
            return { basliklar, satirlar, kisiSayisi: kisiler.length };
        }
        return {
            basliklar: ["Kişi", "Ünvan", "Departman", "Cevap"],
            satirlar: siraliKisiler(kisiler).map((k) => ({
                kisi: k,
                hucreler: [k.ad, alanDegeri(k, "unvan_pozisyon"), alanDegeri(k, "departman"), cevapMetni(soru, k.cevaplar[soru.id], k.cevaplar)]
            })),
            kisiSayisi: kisiler.length
        };
    }

    function soruCiz(liste) {
        soruSeciminiDoldur();
        const soru = SORULAR.find((s) => s.id === durum.soruId);
        if (!soru) return;
        const cevaplayan = liste.filter((k) => !bosMu(k.cevaplar[soru.id])).length;
        const { basliklar, satirlar, kisiSayisi } = soruSatirlari(soru, liste);
        const secim = durum.secilenDeger != null
            ? `<p class="admin-cip">Süzülen cevap: <strong>${esc(dagilimHesapla(soru, liste).satirlar.find((s) => s.anahtar === durum.secilenDeger)?.etiket ?? durum.secilenDeger)}</strong>
                <button type="button" class="button ghost small" data-secim-temizle>Kaldır ✕</button></p>` : "";
        $("soruIcerik").innerHTML = `
            <p class="admin-not">${esc(soru.bolumBaslik)} · ${cevaplayan} / ${liste.length} kişi cevaplamış${soru.tip === "tablo" ? ` · ${satirlar.length} satır` : ""}</p>
            ${soru.tip === "matris" ? matrisHtml(soru, liste) : dagilimGosterilirMi(soru, liste) ? dagilimHtml(soru, liste) : ""}
            ${secim}
            ${soru.tip === "matris" ? "" : `<div class="table-wrap admin-tablo-sar"><table class="answer-table admin-tablo">
                <thead><tr>${basliklar.map((b) => `<th>${esc(b)}</th>`).join("")}</tr></thead>
                <tbody>${satirlar.length ? satirlar.map((s) => `<tr class="admin-satir" data-kisi="${esc(s.kisi.id)}" tabindex="0">${s.hucreler.map((h, i) =>
                    `<td class="admin-hucre${i === 0 ? " admin-hucre-kisi" : ""}">${esc(h || (i === 0 ? "" : "-"))}</td>`).join("")}</tr>`).join("")
                    : `<tr><td colspan="${basliklar.length}" class="admin-bos-satir">${kisiSayisi ? "Satır yok." : "Gösterilecek cevap yok."}</td></tr>`}</tbody>
            </table></div>`}`;
    }

    // ---- veri kalitesi ----
    // Word'e giden ve şu anki cevaplara göre sorulması gereken sorular (formdaki "… ise" kuralları)
    const WORD_DISI = new Set(["haftalik_gun", "vardiya", "gorusmeci"]);
    function uygulanabilir(soru, c) {
        if (WORD_DISI.has(soru.id) || soru.tip === "matris") return false;
        if (soru.tip === "onay" && (soru.secenekler || []).length === 1) return false; // işaretsiz de cevaptır
        const iceriyor = (id, deger) => Array.isArray(c[id]) && c[id].includes(deger);
        switch (soru.id) {
            case "y_diger_aciklama": return iceriyor("yetkiler", "y_diger");
            case "ortam_diger_aciklama": return iceriyor("ortamlar", "diger");
            case "faktor_diger_aciklama": return (c.ortam_faktor || []).some((h) => h.endsWith(":diger"));
            case "bilgi_problemleri": return c.bilgi_gelis !== "Evet";
            case "yonetim_sorumlulugu": case "dogrudan_sayi": case "dolayli_sayi": case "personel_unvanlar":
                return c.liderlik_var !== "Hayır";
            case "risk_trafik_siddet": case "risk_trafik_siklik": return iceriyor("risk_trafik_var", "X");
            case "risk_meslek_siddet": case "risk_meslek_siklik": return iceriyor("risk_meslek_var", "X");
            default: return true;
        }
    }

    // Yalnızca noktalama ("-", "..", "?") içeren cevap
    function anlamsizMi(v) {
        if (typeof v !== "string") return false;
        const t = v.trim();
        return t !== "" && !/[\p{L}\p{N}]/u.test(t);
    }

    // "Haftada 3" yazılıp adet de 3 girilmişse sayı iki kez çarpılır
    function siklikAdetTekrari(g) {
        const adet = sayiyaCevir(g.adet);
        if (Number.isNaN(adet) || adet <= 1) return false;
        return [g.gunluk, g.belirli, g.duzensiz].some((m) => {
            const e = siklikNormal(m).match(/\b(gun|hafta|ay|yil)(?:da|de|ta|te|lik|luk)?\s+(\d+(?:[.,]\d+)?)/);
            return e && parseFloat(e[2].replace(",", ".")) === adet;
        });
    }

    const KALITE_TURLERI = ["Word öncesi uyarı", "Boş soru", "Görev", "Eksik bilgi", "Taslak"];

    function kaliteSorunlari(k) {
        const c = k.cevaplar;
        const sorunlar = [];
        const ekle = (tur, metin) => sorunlar.push({ tur, metin });
        wordOnKontrolUyarilari(k).forEach((u) => ekle("Word öncesi uyarı", u));
        const bos = SORULAR.filter((s) => uygulanabilir(s, c) && bosMu(c[s.id]));
        const anlamsiz = SORULAR.filter((s) => uygulanabilir(s, c) && anlamsizMi(c[s.id]));
        const zorunluAnlamsiz = anlamsiz.filter((s) => s.zorunlu);
        if (zorunluAnlamsiz.length) {
            ekle("Eksik bilgi", `Zorunlu alanda anlamlı cevap yok: ${zorunluAnlamsiz.map((s) => `${kisaEtiket(s)} ("${String(c[s.id]).trim()}")`).join(" · ")}`);
        }
        if (anlamsiz.length > zorunluAnlamsiz.length) {
            const digerleri = anlamsiz.filter((s) => !s.zorunlu);
            ekle("Boş soru", `${digerleri.length} soruda yalnızca "-" gibi işaret var: ${digerleri.slice(0, 5).map(kisaEtiket).join(" · ")}${digerleri.length > 5 ? " …" : ""}`);
        }
        if (bos.length) {
            ekle("Boş soru", `${bos.length} soru boş: ${bos.slice(0, 5).map(kisaEtiket).join(" · ")}${bos.length > 5 ? " …" : ""}`);
        }
        const gorevler = Array.isArray(c.gorevler) ? c.gorevler : [];
        if (!gorevler.length) {
            ekle("Görev", "Görev girilmemiş");
        } else {
            const { yuzdeler, sureler, toplam } = gorevYuzdeleri(gorevler, c.haftalik_gun);
            // Kapasiteyi %20'den fazla aşan toplam çoğunlukla "Günlük" + aylık adet gibi çift sayımdır
            const kapasite = AYLIK_KAPASITE_DK;
            if (toplam > kapasite * 1.2) {
                const enBuyukler = gorevler.map((g, i) => [i, sureler[i] || 0]).sort((a, b) => b[1] - a[1]).slice(0, 2);
                ekle("Görev", `Aylık görev toplamı ${dk(toplam / 60)} saat; ${dk(kapasite / 60)} saati belirgin aşıyor; adet veya sıklık çift sayılmış olabilir, bu da o görevin payını büyütür. En büyükler: ${enBuyukler.map(([i, d]) =>
                    `${i + 1}. ${String(gorevler[i].gorev || "").slice(0, 35)} (${dk(d / 60)} saat)`).join(" · ")}`);
            }
            const hesapsiz = gorevler.map((g, i) => (yuzdeler[i] == null ? i : -1)).filter((i) => i >= 0);
            const tekrar = gorevler.map((g, i) => (siklikAdetTekrari(g) ? i : -1)).filter((i) => i >= 0);
            if (tekrar.length) {
                ekle("Görev", `${tekrar.length} görevde sıklıktaki sayı adet olarak tekrar yazılmış olabilir (ör. "Haftada 3" + adet 3 = haftada 9 sayılır): ${tekrar.slice(0, 3).map((i) =>
                    `${i + 1}. ${String(gorevler[i].gorev || "").slice(0, 35)}`).join(" · ")}${tekrar.length > 3 ? " …" : ""}`);
            }
            if (hesapsiz.length) {
                ekle("Görev", `${hesapsiz.length} görevin yüzdesi hesaplanamadı (dakika veya sıklık okunamadı): ${hesapsiz.slice(0, 3).map((i) =>
                    `${i + 1}. ${String(gorevler[i].gorev || "").slice(0, 40)}`).join(" · ")}${hesapsiz.length > 3 ? " …" : ""}`);
            }
        }
        if (bosMu(c.haftalik_gun)) ekle("Eksik bilgi", "Haftalık çalışma günü seçilmemiş (görev yüzdelerinde 5 gün varsayıldı)");
        if (bosMu(c.gorusmeci)) ekle("Eksik bilgi", "Görüşmeyi yapan kişi girilmemiş");
        if (k.durum !== "tamamlandi") ekle("Taslak", "Kayıt tamamlanmamış (taslak)");
        return sorunlar;
    }

    // ---- ad eşleme sözlüğü (arayüz) ----
    function sozlukGruplari(alan) {
        const gruplar = new Map();
        kayitlar.forEach((k) => {
            const ham = String(k.cevaplar[alan] ?? "").trim();
            if (!ham) return;
            const anahtar = otoAnahtar(ham);
            const g = gruplar.get(anahtar) || { anahtar, yazimlar: new Map(), kisiler: [] };
            g.yazimlar.set(ham, (g.yazimlar.get(ham) || 0) + 1);
            g.kisiler.push(k);
            gruplar.set(anahtar, g);
        });
        return [...gruplar.values()].map((g) => {
            const oto = grupHaritasi.get(`${alan}|${g.anahtar}`) || [...g.yazimlar.keys()][0];
            const standart = sozluk[alan]?.[g.anahtar] || "";
            return { ...g, oto, standart, gecerli: standart || oto };
        });
    }

    // Aynı şeyin farklı yazımı olabilecek gruplar: biri diğerini kapsıyor ya da 1-2 harf farkı var
    function benzerOneriler(alan, gruplar) {
        const kelimeler = (m) => siklikNormal(m).replace(/\([^)]*\)/g, " ").replace(/[^a-z0-9 ]+/g, " ").split(/\s+/).filter(Boolean);
        const tekKelimeOlur = ["vardiya", "gorusmeci", "departman"].includes(alan);
        const yoksay = new Set(sozluk._yoksay?.[alan] || []);
        const standartlar = new Map();
        gruplar.forEach((g) => {
            const s = standartlar.get(g.gecerli) || { ad: g.gecerli, gruplar: [], kisi: 0 };
            s.gruplar.push(g);
            s.kisi += g.kisiler.length;
            standartlar.set(g.gecerli, s);
        });
        const liste = [...standartlar.values()];
        const oneriler = [];
        for (let i = 0; i < liste.length; i++) {
            for (let j = i + 1; j < liste.length; j++) {
                const a = liste[i], b = liste[j];
                const cift = [kucuk(a.ad), kucuk(b.ad)].sort().join("|");
                if (yoksay.has(cift)) continue;
                const ka = kelimeler(a.ad), kb = kelimeler(b.ad);
                const [kisa, uzun] = ka.length <= kb.length ? [ka, kb] : [kb, ka];
                const kapsar = kisa.length > 0 && kisa.length < uzun.length && kisa.every((w) => uzun.includes(w)) && (kisa.length >= 2 || tekKelimeOlur);
                const na = ka.join(" "), nb = kb.join(" ");
                const enKisa = Math.min(na.length, nb.length);
                const yakin = na !== nb && enKisa >= 6 && harfFarki(na, nb) <= (enKisa >= 12 ? 2 : 1);
                if (!kapsar && !yakin && na !== nb) continue;
                // Daha çok kişide geçen ad standart olur; eşitse uzun (daha açıklayıcı) olan.
                // Kişi adlarında tam ad ("Burak Konca") kısasına ("Burak") tercih edilir
                const tamAd = kapsar && (alan === "vardiya" || alan === "gorusmeci");
                const bTercih = tamAd ? kb.length > ka.length : b.kisi > a.kisi || (b.kisi === a.kisi && b.ad.length > a.ad.length);
                const [hedef, kaynak] = bTercih ? [b, a] : [a, b];
                oneriler.push({ kaynak, hedef, cift, neden: na === nb ? "noktalama farkı" : kapsar ? "biri diğerini kapsıyor" : "yazım farkı" });
            }
        }
        return oneriler.sort((x, y) => y.kaynak.kisi + y.hedef.kisi - x.kaynak.kisi - x.hedef.kisi).slice(0, 40);
    }

    function sozlukCiz() {
        const alan = durum.sozlukAlan;
        $("sozlukAlanlar").innerHTML = SOZLUK_ALANLARI.map((a) => {
            const n = Object.keys(sozluk[a.id] || {}).length;
            return `<button type="button" class="admin-cip-btn${a.id === alan ? " secili" : ""}" data-sozluk-alan="${a.id}">${esc(a.ad)}${n ? ` <span class="admin-not">${n}</span>` : ""}</button>`;
        }).join("");
        const gruplar = sozlukGruplari(alan).sort((a, b) => karsilastir(a.gecerli, b.gecerli) || b.kisiler.length - a.kisiler.length);
        const yazimSayisi = new Set(kayitlar.map((k) => String(k.cevaplar[alan] ?? "").trim()).filter(Boolean)).size;
        const standartlar = [...new Set(gruplar.map((g) => g.gecerli))].sort(karsilastir);
        const oneriler = benzerOneriler(alan, gruplar);
        const alanAdi = SOZLUK_ALANLARI.find((a) => a.id === alan).ad;
        const kisiSay = (n) => `<span class="admin-not">${n} kişi</span>`;
        $("sozlukIcerik").innerHTML = `
            <p class="admin-not"><strong>${yazimSayisi}</strong> farklı yazım → <strong>${standartlar.length}</strong> standart ${esc(kucuk(alanAdi))}.
                Büyük/küçük harf, Türkçe karakter ve "Departmanı" gibi ekler zaten birleşir. Aynı standart adı yazdığınız satırlar tek grup olur.</p>
            <datalist id="sozlukListe">${standartlar.map((s) => `<option value="${esc(s)}"></option>`).join("")}</datalist>
            ${oneriler.length ? `${altBaslik("Benzer görünenler", `${oneriler.length} öneri; aynıysa Eşle, farklıysa Yoksay`)}
                <div class="table-wrap admin-tablo-sar"><table class="answer-table admin-tablo"><thead><tr><th>Yazım</th><th>Önerilen standart ad</th><th>Neden</th><th></th></tr></thead><tbody>
                ${oneriler.map((o) => `<tr><td>${esc(o.kaynak.ad)} ${kisiSay(o.kaynak.kisi)}</td><td>${esc(o.hedef.ad)} ${kisiSay(o.hedef.kisi)}</td><td class="admin-not">${esc(o.neden)}</td>
                    <td class="admin-sozluk-islem"><button type="button" class="button secondary small" data-sozluk-esle="${esc(o.kaynak.ad)}" data-hedef="${esc(o.hedef.ad)}">Eşle</button>
                    <button type="button" class="button ghost small" data-sozluk-yoksay="${esc(o.cift)}">Yoksay</button></td></tr>`).join("")}
                </tbody></table></div>` : ""}
            ${altBaslik(`Tüm ${kucuk(alanAdi)} yazımları`)}
            <div class="table-wrap admin-tablo-sar"><table class="answer-table admin-tablo admin-sozluk-tablo"><thead><tr><th>Formdaki yazım(lar)</th><th>Kişi</th><th>Standart ad</th><th></th></tr></thead><tbody>
            ${gruplar.length ? gruplar.map((g) => `<tr${g.standart ? ` class="admin-sozluk-elle"` : ""}>
                <td>${[...g.yazimlar.entries()].map(([y, n]) => `${esc(y)}${n > 1 ? ` <span class="admin-not">×${n}</span>` : ""}`).join("<br>")}</td>
                <td class="admin-sayi"><span title="${esc(g.kisiler.map((k) => k.ad).join(", "))}">${g.kisiler.length}</span></td>
                <td><input class="input" list="sozlukListe" data-sozluk-anahtar="${esc(g.anahtar)}" value="${esc(g.standart)}" placeholder="${esc(g.oto)}" aria-label="${esc(g.oto)} için standart ad"></td>
                <td>${g.standart ? `<button type="button" class="button ghost small" data-sozluk-kaldir="${esc(g.anahtar)}" title="Elle eşlemeyi kaldır">Kaldır</button>` : ""}</td>
            </tr>`).join("") : `<tr><td colspan="4" class="admin-bos-satir">Bu alanda cevap yok.</td></tr>`}
            </tbody></table></div>`;
    }

    // Bir yazım grubunu standart ada bağla; boş ya da otomatik adla aynıysa eşleme kaldırılır
    function sozlukAyarla(alan, anahtar, deger) {
        const temiz = String(deger ?? "").replace(/\s+/g, " ").trim();
        const oto = grupHaritasi.get(`${alan}|${anahtar}`);
        sozluk[alan] = { ...(sozluk[alan] || {}) };
        if (!temiz || temiz === oto) delete sozluk[alan][anahtar];
        else sozluk[alan][anahtar] = temiz;
        if (!Object.keys(sozluk[alan]).length) delete sozluk[alan];
        // Eski standart adla seçilmiş filtre artık eşleşmeyebilir
        if (durum.filtre[alan] !== undefined) durum.filtre[alan] = "";
    }

    // Bir standart adın altındaki tüm yazım gruplarını başka bir standart ada taşı
    function sozlukBirlestir(alan, kaynakAd, hedefAd) {
        sozlukGruplari(alan).filter((g) => g.gecerli === kaynakAd).forEach((g) => sozlukAyarla(alan, g.anahtar, hedefAd));
        // Hedef de otomatik adıyla duruyorsa olduğu gibi kalır
    }

    function kaliteCiz(liste) {
        const satirlar = liste.map((k) => ({ k, sorunlar: kaliteSorunlari(k) }));
        const sayac = Object.fromEntries(KALITE_TURLERI.map((t) => [t, satirlar.filter((s) => s.sorunlar.some((x) => x.tur === t)).length]));
        const sorunsuz = satirlar.filter((s) => !s.sorunlar.length).length;
        const tur = durum.kaliteTur;
        const gosterilen = satirlar.filter((s) => (tur ? s.sorunlar.some((x) => x.tur === tur) : s.sorunlar.length))
            .sort((a, b) => b.sorunlar.length - a.sorunlar.length || karsilastir(a.k.ad, b.k.ad));
        $("kaliteIcerik").innerHTML = `
            <div class="admin-cipler">${KALITE_TURLERI.map((t) => `<button type="button" class="admin-cip-btn${tur === t ? " secili" : ""}" data-kalite-tur="${t}" ${sayac[t] ? "" : "disabled"}>
                ${esc(t)} <strong>${sayac[t]}</strong></button>`).join("")}
                <span class="admin-not">${sorunsuz} / ${liste.length} kişide sorun yok</span></div>
            <div class="table-wrap admin-tablo-sar"><table class="answer-table admin-tablo">
                <thead><tr><th>Kişi</th><th>Ünvan</th><th>Departman</th><th>Sorunlar</th></tr></thead>
                <tbody>${gosterilen.length ? gosterilen.map(({ k, sorunlar }) => `<tr class="admin-satir" data-kisi="${esc(k.id)}" tabindex="0">
                    <td class="admin-hucre-kisi">${esc(k.ad)}</td><td>${esc(alanDegeri(k, "unvan_pozisyon") || "-")}</td><td>${esc(alanDegeri(k, "departman") || "-")}</td>
                    <td><ul class="admin-sorun-liste">${sorunlar.filter((x) => !tur || x.tur === tur).map((x) =>
                        `<li><span class="admin-etiket">${esc(x.tur)}</span> ${esc(x.metin)}</li>`).join("")}</ul></td></tr>`).join("")
                    : `<tr><td colspan="4" class="admin-bos-satir">Gösterilecek sorun yok.</td></tr>`}</tbody>
            </table></div>`;
    }

    // ---- görev havuzu ----
    // ---- iş yükü modeli (yalnızca panel; Word'deki yüzde hesabı değişmez) ----
    // Kapasite: haftalık 45 saat yasal süre × 4 hafta (Word hesabındaki ay tanımıyla aynı) = 180 saat.
    // 6 günlük haftada günlük mesai 450 dk, 5 günlükte 540 dk olur.
    const AYLIK_KAPASITE_DK = 45 * 4 * 60;
    const yukOnbellek = new WeakMap();

    // Word hesabının okuyamadığı süre yazımları: "2 saat", "1,5 saat", "1 saat 30 dk", "30-45" (ortalama)
    function panelDakika(deger) {
        const s = siklikNormal(deger);
        const sayi = (t) => parseFloat(String(t).replace(",", "."));
        const saatDk = s.match(/(\d+(?:[.,]\d+)?)\s*saat\s*(\d+(?:[.,]\d+)?)\s*(?:dk|dakika)/);
        if (saatDk) return sayi(saatDk[1]) * 60 + sayi(saatDk[2]);
        const aralik = s.match(/(\d+(?:[.,]\d+)?)\s*-\s*(\d+(?:[.,]\d+)?)/);
        const tek = s.match(/\d+(?:[.,]\d+)?/);
        if (!tek) return NaN;
        const n = aralik ? (sayi(aralik[1]) + sayi(aralik[2])) / 2 : sayi(tek[0]);
        return /saat|\bsa\b/.test(s) ? n * 60 : n;
    }

    function isYuku(k) {
        if (yukOnbellek.has(k)) return yukOnbellek.get(k);
        const c = k.cevaplar;
        const gorevler = Array.isArray(c.gorevler) ? c.gorevler : [];
        const aylikGun = String(c.haftalik_gun ?? "").trim() === "6" ? 24 : 20;
        const mesai = AYLIK_KAPASITE_DK / aylikGun;
        const ham = gorevYuzdeleri(gorevler, c.haftalik_gun);
        const satirlar = gorevler.map((g, i) => {
            const notlar = [];
            let dakika = gorevDakika(g.yuzde);
            if (Number.isNaN(dakika) && String(g.yuzde ?? "").trim()) {
                dakika = panelDakika(g.yuzde);
                if (!Number.isNaN(dakika)) notlar.push(`süre "${String(g.yuzde).trim()}" ${dk(dakika)} dk okundu`);
            }
            let carpan = gorevAylikCarpan(g, aylikGun);
            let adet = sayiyaCevir(g.adet);
            if (Number.isNaN(adet) && String(g.adet ?? "").trim()) {
                // Adet sütununa sıklık yazılmış ("6 ayda 1")
                const adettenSiklik = siklikAylikCarpan(g.adet, aylikGun);
                if (adettenSiklik != null && carpan == null) {
                    carpan = adettenSiklik;
                    notlar.push(`sıklık adet sütunundan okundu ("${String(g.adet).trim()}")`);
                }
            }
            if (Number.isNaN(adet)) adet = 1;
            if (Number.isNaN(dakika) || carpan == null) {
                return { ham: ham.sureler[i], aylik: null, yuzde: null, notlar, neden: Number.isNaN(dakika) ? "süre okunamadı" : "sıklık yazılmamış", duzeltildi: false };
            }
            let aylik = dakika * adet * carpan;
            // Tek bir görevin ortalama günlük yükü mesaiyi aşamaz: süre büyük olasılıkla toplam yazılmıştır
            if (aylik / aylikGun > mesai) {
                const adetsiz = dakika * carpan;
                if (adet > 1 && adetsiz / aylikGun <= mesai) {
                    aylik = adetsiz;
                    notlar.push(`günde ${dk((dakika * adet * carpan) / aylikGun / 60)} saat çıkıyordu; süre toplam sayıldı, adet (${adet}) çarpılmadı`);
                } else {
                    notlar.push(`günde ${dk(aylik / aylikGun / 60)} saat çıkıyordu; bir tam mesaiyle (${dk(mesai / 60)} saat/gün) sınırlandı`);
                    aylik = mesai * aylikGun;
                }
            }
            return { ham: ham.sureler[i], aylik, yuzde: null, notlar, neden: "", duzeltildi: notlar.length > 0 };
        });
        const toplam = satirlar.reduce((t, s) => t + (s.aylik || 0), 0);
        satirlar.forEach((s) => { s.yuzde = s.aylik == null || !toplam ? null : (s.aylik / toplam) * 100; });
        const sonuc = {
            satirlar,
            hamToplam: ham.toplam,
            toplam,
            oran: toplam / AYLIK_KAPASITE_DK,
            hesaplanan: satirlar.filter((s) => s.aylik != null).length,
            hesapsiz: satirlar.filter((s) => s.aylik == null).length,
            duzeltilen: satirlar.filter((s) => s.duzeltildi).length,
            aylikGun
        };
        yukOnbellek.set(k, sonuc);
        return sonuc;
    }

    // Analizlerde kullanılan süre: düzeltilmiş beyan ya da kişinin görev paylarının 180 saate ölçeklenmesi
    const SURE_ESASLARI = {
        duzgun: "düzeltilmiş beyan",
        olcekli: "görev payı × kişi başı 180 saat"
    };
    function gorevAylikDegeri(y, i) {
        const s = y.satirlar[i];
        if (!s || s.aylik == null) return null;
        return durum.sureEsasi === "olcekli" ? (s.yuzde / 100) * AYLIK_KAPASITE_DK : s.aylik;
    }
    const kisiAylik = (k) => {
        const y = isYuku(k);
        return durum.sureEsasi === "olcekli" ? (y.toplam ? AYLIK_KAPASITE_DK : 0) : y.toplam;
    };

    function gorevSatirlari(liste) {
        const satirlar = [];
        liste.forEach((k) => {
            const gorevler = Array.isArray(k.cevaplar.gorevler) ? k.cevaplar.gorevler : [];
            const y = isYuku(k);
            gorevler.forEach((g, i) => {
                const metin = String(g.gorev ?? "").trim();
                if (!metin && bosMu(g.yuzde)) return;
                satirlar.push({
                    kisi: k,
                    metin: metin || "(görev adı yok)",
                    dakika: String(g.yuzde ?? "").trim(),
                    adet: String(g.adet ?? "").trim(),
                    siklik: [g.gunluk, g.belirli, g.duzensiz].map((v) => String(v ?? "").trim()).filter(Boolean).join(" / "),
                    sa: String(g.sa ?? "").trim(),
                    aylik: gorevAylikDegeri(y, i),
                    yuzde: y.satirlar[i]?.yuzde ?? null
                });
            });
        });
        return satirlar;
    }

    // Benzer görev: kelime kökü (ilk 6 harf) kümelerinin Jaccard benzerliği >= 0,5
    const DURAK = new Set(["ile", "icin", "olan", "gibi", "veya", "olarak", "her", "tum", "the", "and"]);
    function kelimeKumesi(metin) {
        return new Set(siklikNormal(metin).replace(/[^a-z0-9 ]+/g, " ").split(/\s+/)
            .filter((w) => w.length >= 3 && !DURAK.has(w)).map((w) => w.slice(0, 6)));
    }

    function benzerlik(a, b) {
        if (!a.size || !b.size) return 0;
        let ortak = 0;
        a.forEach((w) => { if (b.has(w)) ortak++; });
        return ortak / (a.size + b.size - ortak);
    }

    function gorevGruplari(satirlar, birlestir) {
        const gruplar = [];
        [...satirlar].sort((a, b) => (b.aylik ?? -1) - (a.aylik ?? -1)).forEach((s) => {
            const anahtar = kucuk(s.metin).replace(/\s+/g, " ");
            const kume = kelimeKumesi(s.metin);
            let g = gruplar.find((x) => x.anahtar === anahtar || (birlestir && benzerlik(x.kume, kume) >= 0.5));
            if (!g) { g = { anahtar, kume, satirlar: [] }; gruplar.push(g); }
            g.satirlar.push(s);
        });
        return gruplar.map((g) => {
            const hesapli = g.satirlar.filter((s) => s.aylik != null);
            const kisiler = [...new Map(g.satirlar.map((s) => [s.kisi.id, s.kisi])).values()];
            return {
                metin: g.satirlar[0].metin,
                yazim: new Set(g.satirlar.map((s) => s.metin)).size,
                yazimlar: [...new Set(g.satirlar.map((s) => s.metin))],
                adet: g.satirlar.length,
                kisiler,
                aylik: hesapli.reduce((t, s) => t + s.aylik, 0),
                ortYuzde: hesapli.length ? hesapli.reduce((t, s) => t + s.yuzde, 0) / hesapli.length : null,
                surekli: g.satirlar.filter((s) => s.sa === "S").length,
                araSira: g.satirlar.filter((s) => s.sa === "A").length,
                hesapsiz: g.satirlar.length - hesapli.length
            };
        }).sort((a, b) => b.aylik - a.aylik || b.kisiler.length - a.kisiler.length);
    }

    function gorevHavuzuVerisi(liste) {
        const terim = kucuk(durum.gorevAra).trim();
        const satirlar = gorevSatirlari(liste).filter((s) => !terim || kucuk(s.metin).includes(terim));
        return { satirlar, gruplar: gorevGruplari(satirlar, durum.gorevGrupla) };
    }

    const dk = (n) => Math.round(n).toLocaleString("tr-TR");

    function gorevHavuzuCiz(liste) {
        const { satirlar, gruplar } = gorevHavuzuVerisi(liste);
        const toplam = gruplar.reduce((t, g) => t + g.aylik, 0);
        const hesapsiz = satirlar.filter((s) => s.aylik == null).length;
        const enBuyuk = Math.max(1, ...gruplar.map((g) => g.aylik));
        $("gorevIcerik").innerHTML = `
            <p class="admin-not">${satirlar.length} görev · ${gruplar.length} ${durum.gorevGrupla ? "grup (benzerler birleşik)" : "farklı görev"} · toplam aylık ${dk(toplam)} dk (${SURE_ESASLARI[durum.sureEsasi]})${hesapsiz ? ` · ${hesapsiz} görev hesaplanamadı (Zaman Dağılımı sekmesine bakın)` : ""}</p>
            <div class="table-wrap admin-tablo-sar"><table class="answer-table admin-tablo">
                <thead><tr><th>Görev</th><th>Kişi</th><th>Aylık toplam (dk)</th><th title="Görevin, onu yapan kişinin aylık iş yükündeki ortalama payı">Kişi içi pay</th><th>S / A</th><th>Yapanlar</th></tr></thead>
                <tbody>${gruplar.length ? gruplar.map((g) => `<tr>
                    <td class="admin-hucre" title="${esc(g.yazimlar.join("\n"))}">${esc(g.metin)}${g.yazim > 1 ? ` <span class="admin-not">(+${g.yazim - 1} benzer yazım)</span>` : ""}</td>
                    <td class="admin-sayi">${g.kisiler.length}</td>
                    <td class="admin-bar-hucre"><span class="admin-mini-bar" style="width:${(g.aylik / enBuyuk) * 100}%"></span><span class="admin-sayi">${g.aylik ? dk(g.aylik) : "-"}</span></td>
                    <td class="admin-sayi">${g.ortYuzde == null ? "-" : yuzdeMetni(g.ortYuzde)}</td>
                    <td class="admin-sayi">${g.surekli} / ${g.araSira}</td>
                    <td class="admin-hucre">${g.kisiler.map((k) => `<button type="button" class="admin-kisi-link" data-kisi-ac="${esc(k.id)}">${esc(k.ad)}</button>`).join(", ")}</td>
                </tr>`).join("") : `<tr><td colspan="6" class="admin-bos-satir">Görev bulunamadı.</td></tr>`}</tbody>
            </table></div>`;
    }

    // ---- karşılaştırma ----
    const RISK_SEVIYE = ["Düşük", "Orta", "Yüksek"];
    const YOK_CEVAP = /^(yok|yoktur|hayır|hayir|-|\.)\.?$/i;

    function karsilastirmaVerisi(liste, alan) {
        const gruplar = new Map();
        liste.forEach((k) => {
            const ad = grupDegeri(k, alan) || "(boş)";
            if (!gruplar.has(ad)) gruplar.set(ad, []);
            gruplar.get(ad).push(k);
        });
        return [...gruplar.entries()].map(([ad, kisiler]) => {
            let gorev = 0, surekli = 0, araSira = 0, aylik = 0;
            const memnuniyet = [];
            kisiler.forEach((k) => {
                const c = k.cevaplar;
                const g = Array.isArray(c.gorevler) ? c.gorevler : [];
                gorev += g.length;
                surekli += g.filter((x) => x.sa === "S").length;
                araSira += g.filter((x) => x.sa === "A").length;
                aylik += kisiAylik(k);
                const m = parseFloat(c.memnuniyet);
                if (!Number.isNaN(m)) memnuniyet.push(m);
            });
            const say = (fn) => kisiler.filter(fn).length;
            return {
                ad, kisi: kisiler.length, gorev, aylik,
                kisiBasi: aylik / kisiler.length,
                surekliOran: surekli + araSira ? (surekli / (surekli + araSira)) * 100 : null,
                memnuniyet: memnuniyet.length ? memnuniyet.reduce((a, b) => a + b, 0) / memnuniyet.length : null,
                memnuniyetSayi: memnuniyet.length,
                doluluk: kisiler.reduce((t, k) => t + k.doluluk, 0) / kisiler.length,
                liderlik: say((k) => k.cevaplar.liderlik_var === "Evet"),
                risk: say((k) => RISK_SEVIYE.includes(k.cevaplar.risk_kaza_siddet)
                    || (k.cevaplar.risk_trafik_var || []).includes("X") || (k.cevaplar.risk_meslek_var || []).includes("X")),
                sikinti: say((k) => !bosMu(k.cevaplar.personel_sikintisi) && !YOK_CEVAP.test(String(k.cevaplar.personel_sikintisi).trim()))
            };
        }).sort((a, b) => b.kisi - a.kisi || karsilastir(a.ad, b.ad));
    }

    const KARSILASTIRMA_SUTUNLARI = [
        { ad: "Kişi", deger: (g) => g.kisi },
        { ad: "Görev", deger: (g) => g.gorev },
        { ad: "Aylık iş yükü (dk)", deger: (g) => Math.round(g.aylik), metin: (g) => dk(g.aylik) },
        { ad: "Kişi başı aylık (dk)", deger: (g) => Math.round(g.kisiBasi), metin: (g) => dk(g.kisiBasi), bar: true },
        { ad: "Sürekli görev oranı", deger: (g) => g.surekliOran, metin: (g) => (g.surekliOran == null ? "-" : `%${Math.round(g.surekliOran)}`) },
        { ad: "Memnuniyet (1-5)", deger: (g) => g.memnuniyet, metin: (g) => (g.memnuniyet == null ? "-" : `${g.memnuniyet.toFixed(1).replace(".", ",")} (${g.memnuniyetSayi})`) },
        { ad: "Doluluk", deger: (g) => Math.round(g.doluluk), metin: (g) => `%${Math.round(g.doluluk)}` },
        { ad: "Bağlı personeli olan", deger: (g) => g.liderlik },
        { ad: "Risk belirten", deger: (g) => g.risk },
        { ad: "Personel sıkıntısı belirten", deger: (g) => g.sikinti }
    ];

    function karsilastirmaCiz(liste) {
        const alan = $("grupAlan").value;
        const veri = karsilastirmaVerisi(liste, alan);
        const enBuyuk = Math.max(1, ...veri.map((g) => g.kisiBasi));
        const grupAdi = $("grupAlan").selectedOptions[0].textContent;
        $("karsilastirmaIcerik").innerHTML = `
            <p class="admin-not">${veri.length} ${grupAdi.toLocaleLowerCase("tr-TR")} · aylık iş yükü görevlerin dakika × adet × sıklık toplamıdır; hesaplanamayan görevler dahil değildir</p>
            <div class="table-wrap admin-tablo-sar"><table class="answer-table admin-tablo">
                <thead><tr><th>${esc(grupAdi)}</th>${KARSILASTIRMA_SUTUNLARI.map((s) => `<th>${esc(s.ad)}</th>`).join("")}</tr></thead>
                <tbody>${veri.map((g) => `<tr class="admin-satir" data-grup-filtre="${esc(g.ad)}" tabindex="0" title="Bu gruba filtrele">
                    <td class="admin-hucre-kisi">${esc(g.ad)}</td>
                    ${KARSILASTIRMA_SUTUNLARI.map((s) => s.bar
                        ? `<td class="admin-bar-hucre"><span class="admin-mini-bar" style="width:${(g.kisiBasi / enBuyuk) * 100}%"></span><span class="admin-sayi">${s.metin(g)}</span></td>`
                        : `<td class="admin-sayi">${esc(s.metin ? s.metin(g) : s.deger(g))}</td>`).join("")}
                </tr>`).join("")}</tbody>
            </table></div>`;
    }

    // ---- raporlama ağacı ----
    const adAnahtari = (s) => siklikNormal(String(s ?? "")).replace(/[^a-z ]+/g, " ").replace(/\s+/g, " ").trim();

    // Amir adı kayıtlı kişilerden biriyle 1 harf (uzun adlarda 2) farkla eşleşiyorsa o kişidir
    function harfFarki(a, b) {
        if (Math.abs(a.length - b.length) > 2) return 99;
        let onceki = Array.from({ length: b.length + 1 }, (_, i) => i);
        for (let i = 1; i <= a.length; i++) {
            const satir = [i];
            for (let j = 1; j <= b.length; j++) {
                satir[j] = Math.min(onceki[j] + 1, satir[j - 1] + 1, onceki[j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1));
            }
            onceki = satir;
        }
        return onceki[b.length];
    }

    function benzerKisi(anahtar, kisiler) {
        const sinir = anahtar.length >= 12 ? 2 : 1;
        const adaylar = [...kisiler.keys()].filter((k) => harfFarki(anahtar, k) <= sinir);
        return adaylar.length === 1 ? adaylar[0] : null;
    }

    // Raporlama düzeltmeleri: formu değiştirmeden şemadaki bağlılığı düzeltir; Ad Eşleme sözlüğüyle saklanır / yedeklenir
    function raporDuzeltmeleri() {
        const r = sozluk._raporlama || {};
        return { ust: r.ust && typeof r.ust === "object" ? r.ust : {}, esle: r.esle && typeof r.esle === "object" ? r.esle : {}, adlar: r.adlar && typeof r.adlar === "object" ? r.adlar : {} };
    }
    function raporDuzeltmeYaz(d) {
        sozluk._raporlama = d;
        if (!Object.keys(d.ust).length && !Object.keys(d.esle).length) delete sozluk._raporlama;
        sozlukYaz();
    }
    function raporDuzeltmeHtml(kayitliAdlar, kayitsizAdlar) {
        const d = raporDuzeltmeleri();
        const ad = (anahtar) => d.adlar[anahtar] || anahtar;
        const satirlar = [
            ...Object.entries(d.ust).map(([a, u]) => [ad(a), u.length ? `Amir: ${u.join(", ")}${u.length > 1 ? " (ortak / dönüşümlü)" : ""}` : "En üstte (amiri gösterilmez)", `ust|${a}`]),
            ...Object.entries(d.esle).map(([a, h]) => [ad(a), `"${ad(a)}" adı ${h} ile aynı kişi`, `esle|${a}`])
        ];
        const adlar = [...new Set([...kayitliAdlar, ...kayitsizAdlar])].sort(karsilastir);
        return `<details class="admin-sunum-ayar"${durum.raporDuzAcik ? " open" : ""} data-rd-panel><summary>Raporlama düzeltmeleri (${satirlar.length})</summary>
            <p class="admin-not">Formdaki cevabı değiştirmeden şemadaki bağlılığı düzeltir. Birden çok amir virgülle yazılır (ilki asıl amir, diğerleri ortak / dönüşümlü).
                Görüşülmemiş amirlere de (kesik çizgili kutular) amir atanabilir. Düzeltmeler Ad Eşleme sözlüğüyle saklanır ve "Sözlüğü indir" ile yedeklenir.</p>
            ${satirlar.length ? `<table class="admin-tanim-tablo"><thead><tr><th>Kişi / amir</th><th>Düzeltme</th><th></th></tr></thead><tbody>
                ${satirlar.map(([k, t, id]) => `<tr><td>${esc(k)}</td><td>${esc(t)}</td><td><button type="button" class="button ghost small" data-rd-sil="${esc(id)}">Kaldır</button></td></tr>`).join("")}</tbody></table>` : ""}
            <datalist id="rdAdlar">${adlar.map((a) => `<option value="${esc(a)}">`).join("")}</datalist>
            <div class="admin-tanim-arac">
                <input class="input" list="rdAdlar" data-rd-kisi placeholder="Kişi ya da amir adı" aria-label="Düzeltilecek kişi ya da amir">
                <select class="input" data-rd-tur aria-label="Düzeltme türü"><option value="ust">amiri / amirleri</option><option value="tepe">en üstte gösterilsin</option><option value="esle">şu kayıtlı kişiyle aynı</option></select>
                <input class="input" list="rdAdlar" data-rd-hedef placeholder="Amir adı (birden çoksa virgülle)" aria-label="Amir ya da eşlenecek kişi">
                <button type="button" class="button secondary small" data-rd-ekle>Ekle</button>
            </div></details>`;
    }

    // Raporlama ağacı: "şema" (organizasyon şeması gibi; amir üstte, bağlıları altında yan yana) ya da "liste" (girintili)
    const SEMA_YAPRAK_ESIGI = 4; // bu sayıdan çok "ekibi olmayan" bağlı varsa tek sütunda toplanır
    function raporAgaciCiz(liste) {
        const kisiler = new Map(liste.map((k) => [adAnahtari(k.ad), k]));
        const cocuklar = new Map();
        const kayitsizAmirler = new Map();
        const kokler = [];
        const yazimFarki = new Map();
        const cokluAmir = new Map();
        // Raporlama düzeltmeleri (sözlükte saklanır): ust = kişinin / amirin amir(ler)i ([] = tepe), esle = amir adı → kayıtlı kişi
        const duz = raporDuzeltmeleri();
        const duzeltilen = new Map();
        const ekCocuklar = new Map();
        const esleAd = (ad) => duz.esle[adAnahtari(ad)] || ad;
        const ekle = (harita, ust, alt) => { if (!harita.has(ust)) harita.set(ust, []); if (!harita.get(ust).includes(alt)) harita.get(ust).push(alt); };
        // Bir amir adını düğüm anahtarına çevirir: kayıtlı kişi ya da (yazım farkları birleşmiş) kaydı olmayan amir
        const kayitsizAnahtar = (ad, bilgi = {}) => {
            let ust = adAnahtari(ad);
            if (!ust) return null;
            if (!kisiler.has(ust) && !kayitsizAmirler.has(ust)) {
                const ayni = [...kayitsizAmirler.keys()].find((x) => Math.min(x.length, ust.length) >= 5 && harfFarki(x, ust) <= 1);
                if (ayni) ust = ayni;
                else kayitsizAmirler.set(ust, { ad: String(ad).trim(), unvan: bilgi.unvan || "", departman: bilgi.departman || "" });
            }
            return ust;
        };
        // Ebeveynleri bağlar: ilki asıl amir (alt ağaç onun altında), diğerleri ortak / dönüşümlü amir
        const bagla = (ben, ustler) => {
            const temiz = [...new Set(ustler.filter((u) => u && u !== ben))];
            if (!temiz.length) { kokler.push(ben); return; }
            ekle(cocuklar, temiz[0], ben);
            temiz.slice(1).forEach((u) => ekle(ekCocuklar, u, ben));
        };
        liste.forEach((k) => {
            const c = k.cevaplar;
            const ben = adAnahtari(k.ad);
            const ham = String(c.ust_amir_ismi ?? "").trim();
            const bilgi = { unvan: String(c.ust_amir_pozisyonu || "").trim(), departman: String(c.ust_amir_departman || "").trim() };
            // "Ad Soyad, Ad Soyad" / "A ve B" yazılmışsa her parça ayrı denenir; ilk kayıtlı kişi amir sayılır
            const parcalar = ham.split(/\s*(?:[,;\/&]|\sve\s)\s*/).map((x) => x.trim()).filter(Boolean).map(esleAd);
            const eslesme = (ad) => {
                const a = adAnahtari(ad);
                if (kisiler.has(a)) return a;
                const b = a ? benzerKisi(a, kisiler) : null;
                if (b && b !== ben) return b;
                // Kısaltılmış yazım: yazılan tüm kelimeler tek bir kayıtlı adda geçiyorsa ("Yılmaz Mert" → "Yılmaz Mert Yıldız")
                const kelimeler = a.split(" ").filter(Boolean);
                if (kelimeler.length < 2) return null;
                const aday = [...kisiler.keys()].filter((x) => x !== ben && kelimeler.every((w) => x.split(" ").includes(w)));
                return aday.length === 1 ? aday[0] : null;
            };
            // Düzeltme varsa formdaki amir yerine o kullanılır (birden çok amir olabilir; [] = tepe)
            if (duz.ust[ben]) {
                duzeltilen.set(ben, duz.ust[ben]);
                bagla(ben, duz.ust[ben].map(esleAd).map((ad) => eslesme(ad) || kayitsizAnahtar(ad)));
                return;
            }
            let ust = adAnahtari(parcalar[0] || "");
            const bulunan = parcalar.map(eslesme).find((x) => x && x !== ben);
            if (bulunan) {
                if (parcalar.length > 1) cokluAmir.set(ben, ham);
                else if (bulunan !== ust) yazimFarki.set(ben, ham);
                ust = bulunan;
            } else if (ust) ust = kayitsizAnahtar(parcalar[0], bilgi);
            bagla(ben, [ust]);
        });
        // Kaydı olmayan amirlerin kendi amirleri (ör. "Münevver Çetinkaya → Eren Demir")
        const eslesKayitli = (ad) => { const a = adAnahtari(esleAd(ad)); return kisiler.has(a) ? a : (benzerKisi(a, kisiler) || null); };
        [...kayitsizAmirler.keys()].forEach((anahtar) => {
            if (!duz.ust[anahtar]) { kokler.push(anahtar); return; }
            duzeltilen.set(anahtar, duz.ust[anahtar]);
            bagla(anahtar, duz.ust[anahtar].map((ad) => eslesKayitli(ad) || kayitsizAnahtar(esleAd(ad))));
        });
        // Düzeltmeyle yeni eklenen ve kimseye bağlanmayan kayıtsız amirler de tepeye
        [...kayitsizAmirler.keys()].forEach((a) => { if (!kokler.includes(a) && ![...cocuklar.values(), ...ekCocuklar.values()].some((x) => x.includes(a))) kokler.push(a); });
        const altlari = (anahtar) => (cocuklar.get(anahtar) || []).slice().sort((a, b) => karsilastir(kisiler.get(a)?.ad, kisiler.get(b)?.ad));
        // Alt ağaçtaki toplam kişi (döngüye karşı korumalı)
        const toplamAlt = (anahtar, gorulen = new Set()) => {
            if (gorulen.has(anahtar)) return 0;
            gorulen.add(anahtar);
            return altlari(anahtar).reduce((t, a) => t + 1 + toplamAlt(a, gorulen), 0);
        };
        const siraliKokler = kokler.slice().sort((a, b) => toplamAlt(b) - toplamAlt(a) || karsilastir(kisiler.get(a)?.ad || kayitsizAmirler.get(a)?.ad, kisiler.get(b)?.ad || kayitsizAmirler.get(b)?.ad));

        const notlar = (k, anahtar) => {
            const ayrica = (k.cevaplar.diger_iletisim || []).map((s) => String(s.kisi || "").trim()).filter((x) => x && !anlamsizMi(x));
            return [ayrica.length ? `ayrıca raporladığı: ${ayrica.join(", ")}` : "",
                yazimFarki.has(anahtar) ? `amir adını "${yazimFarki.get(anahtar)}" yazmış, kayıtlı kişiyle eşleştirildi` : "",
                cokluAmir.has(anahtar) ? `amir olarak birden çok ad yazmış ("${cokluAmir.get(anahtar)}"); ilk kayıtlı kişiye bağlandı` : "",
                duzeltilen.has(anahtar) ? `raporlama düzeltmesi: ${duzeltilen.get(anahtar).length ? `amir ${duzeltilen.get(anahtar).join(", ")}` : "en üstte gösterilir"}` : ""].filter(Boolean);
        };
        const kartHtml = (anahtar, { kisa = false, sayi = 0, sema = false, ortak = false } = {}) => {
            const k = kisiler.get(anahtar);
            const rozet = `${sayi ? `<span class="admin-sema-rozet">${sayi} bağlı</span>` : ""}${ortak ? '<span class="admin-sema-ortak">ortak / dönüşümlü amir</span>' : ""}`;
            if (k) {
                const alt = kisa ? alanDegeri(k, "unvan_pozisyon") : [alanDegeri(k, "unvan_pozisyon"), alanDegeri(k, "departman")].filter(Boolean).join(" · ");
                const n = notlar(k, anahtar);
                const ipucu = [[k.ad, alanDegeri(k, "unvan_pozisyon"), alanDegeri(k, "bolum"), alanDegeri(k, "departman")].filter(Boolean).join(" · "), ...n].join("\n");
                return `<button type="button" class="admin-dugum${ortak ? " ortak" : ""}" data-kisi-ac="${esc(k.id)}" title="${esc(ipucu)}">
                    <strong>${esc(k.ad)}${sema && n.length ? ' <span class="admin-sema-not" aria-hidden="true">ⓘ</span>' : ""}</strong><span>${esc(alt || "-")}</span>
                    ${sema || kisa ? "" : n.map((x) => `<span class="admin-ayrica">${esc(x)}</span>`).join("")}${rozet}</button>`;
            }
            const a = kayitsizAmirler.get(anahtar);
            return `<div class="admin-dugum kayitsiz${ortak ? " ortak" : ""}" title="Görüşme kaydı yok; bağlı kişilerin cevabından${duzeltilen.has(anahtar) ? ` · raporlama düzeltmesi: amir ${esc(duzeltilen.get(anahtar).join(", "))}` : ""}"><strong>${esc(a.ad)}</strong>
                <span>${esc([a.unvan, a.departman].filter(Boolean).join(" · ") || "kayıt yok")}</span><span>görüşülmedi</span>${rozet}</div>`;
        };

        // --- Şema görünümü ---
        const semaZiyaret = new Set();
        const semaDugum = (anahtar) => {
            if (semaZiyaret.has(anahtar)) return "";
            semaZiyaret.add(anahtar);
            const altlar = altlari(anahtar).filter((a) => !semaZiyaret.has(a));
            const dallar = altlar.filter((a) => altlari(a).length);
            const yapraklar = altlar.filter((a) => !altlari(a).length);
            const ogeler = dallar.map(semaDugum);
            if (yapraklar.length > SEMA_YAPRAK_ESIGI) {
                yapraklar.forEach((a) => semaZiyaret.add(a));
                ogeler.push(`<li><div class="admin-sema-grup">${yapraklar.map((a) => kartHtml(a, { kisa: true, sema: true })).join("")}</div></li>`);
            } else ogeler.push(...yapraklar.map(semaDugum));
            const ekler = (ekCocuklar.get(anahtar) || []).map((a) => `<li>${kartHtml(a, { kisa: true, sema: true, ortak: true })}</li>`);
            const icerik = [...ogeler.filter(Boolean), ...ekler];
            return `<li>${kartHtml(anahtar, { sayi: altlar.length + ekler.length, sema: true })}${icerik.length ? `<ul>${icerik.join("")}</ul>` : ""}</li>`;
        };
        const agaclar = siraliKokler.filter((a) => altlari(a).length || (ekCocuklar.get(a) || []).length);
        const tekler = siraliKokler.filter((a) => !altlari(a).length && !(ekCocuklar.get(a) || []).length && kisiler.has(a));
        const semaGovde = agaclar.map((a) => `<div class="admin-sema-agac"><ul>${semaDugum(a)}</ul></div>`).join("");
        const donguSema = [...kisiler.keys()].filter((a) => !semaZiyaret.has(a) && !tekler.includes(a));
        const sema = `${semaGovde}
            ${donguSema.length ? `<div class="admin-sema-agac"><p class="admin-not">Birbirini amir göstermiş (döngü):</p><ul>${donguSema.map(semaDugum).join("")}</ul></div>` : ""}
            ${tekler.length ? `<div class="admin-sema-tekler"><p class="admin-not">Amiri belirtilmemiş ya da kimse ona bağlı değil (${tekler.length} kişi):</p>
                <div class="admin-sema-grup yatay">${tekler.map((a) => kartHtml(a, { kisa: true, sema: true })).join("")}</div></div>` : ""}`;

        // --- Liste görünümü (girintili) ---
        const ziyaret = new Set();
        const dugum = (anahtar) => {
            if (ziyaret.has(anahtar)) return "";
            ziyaret.add(anahtar);
            const altlar = altlari(anahtar);
            const ekler = (ekCocuklar.get(anahtar) || []).map((a) => `<li>${kartHtml(a, { kisa: true, ortak: true })}</li>`);
            const alt = [...altlar.map(dugum).filter(Boolean), ...ekler].join("");
            const toplam = altlar.length + ekler.length;
            return `<li>${kartHtml(anahtar)}${toplam ? `<span class="admin-alt-sayi">${toplam} kişi bağlı</span>` : ""}${alt ? `<ul>${alt}</ul>` : ""}</li>`;
        };
        let listeGovde = siraliKokler.map(dugum).join("");
        const dongu = [...kisiler.keys()].filter((a) => !ziyaret.has(a));
        if (dongu.length) listeGovde += dongu.map(dugum).join("");

        const gorunum = durum.agacGorunum === "liste" ? "liste" : "sema";
        $("raporIcerik").innerHTML = `
            <div class="admin-tanim-arac">
                <div class="admin-cipler" role="group" aria-label="Görünüm">
                    <button type="button" class="admin-cip-btn${gorunum === "sema" ? " secili" : ""}" data-agac-gorunum="sema">Şema</button>
                    <button type="button" class="admin-cip-btn${gorunum === "liste" ? " secili" : ""}" data-agac-gorunum="liste">Liste</button>
                </div>
                <span class="admin-not">${liste.length} kişi · ${agaclar.length} raporlama hattı · ${kayitsizAmirler.size} kaydı olmayan amir (kesik çizgili)${yazimFarki.size ? ` · ${yazimFarki.size} amir adı farklı yazılmış, eşleştirildi` : ""}${cokluAmir.size ? ` · ${cokluAmir.size} kişi birden çok amir yazmış (ilk kayıtlı kişiye bağlandı)` : ""}${dongu.length ? ` · ${dongu.length} kişi döngüde` : ""}
                    · amir adı "1. Genel bilgiler"deki üst amir cevabından alınır; ⓘ işaretli kartlarda ek not var (üzerine gelin); kişiye tıklayınca formu açılır</span>
            </div>
            ${raporDuzeltmeHtml([...kisiler.values()].map((k) => k.ad), [...kayitsizAmirler.values()].map((a) => a.ad))}
            ${!liste.length ? `<p class="admin-bos-satir">Kişi yok.</p>` : gorunum === "sema" ? `<div class="admin-sema">${sema}</div>` : `<ul class="admin-agac">${listeGovde}</ul>`}`;
        // Geniş ağaçlar açılışta en üstteki amirin hizasından başlar
        $("raporIcerik").querySelectorAll(".admin-sema-agac").forEach((a) => {
            const kok = a.querySelector(".admin-dugum");
            if (kok && a.scrollWidth > a.clientWidth) a.scrollLeft = kok.offsetLeft - a.clientWidth / 2 + kok.offsetWidth / 2;
        });
    }

    // ---- Excel dökümü (.xlsx, PizZip ile) ----
    const XML_BAS = '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n';
    const xmlEsc = (s) => String(s ?? "").replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F]/g, "")
        .replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;").replaceAll('"', "&quot;");
    const sutunHarfi = (i) => { let s = ""; for (i++; i > 0; i = Math.floor((i - 1) / 26)) s = String.fromCharCode(65 + ((i - 1) % 26)) + s; return s; };

    function sayfaXml(basliklar, satirlar) {
        const hucre = (v, r, c, stil) => {
            const ref = `${sutunHarfi(c)}${r}`;
            if (typeof v === "number" && Number.isFinite(v)) return `<c r="${ref}"${stil}><v>${v}</v></c>`;
            const metin = String(v ?? "");
            if (!metin) return "";
            return `<c r="${ref}" t="inlineStr"${stil}><is><t xml:space="preserve">${xmlEsc(metin.slice(0, 32000))}</t></is></c>`;
        };
        const genislik = basliklar.map((b, c) => Math.min(60, Math.max(10, String(b).length,
            ...satirlar.slice(0, 200).map((s) => Math.max(...String(s[c] ?? "").split("\n").map((x) => x.length))))));
        const son = sutunHarfi(Math.max(0, basliklar.length - 1));
        return `${XML_BAS}<worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">
<sheetViews><sheetView workbookViewId="0"><pane ySplit="1" topLeftCell="A2" activePane="bottomLeft" state="frozen"/></sheetView></sheetViews>
<cols>${genislik.map((g, i) => `<col min="${i + 1}" max="${i + 1}" width="${g + 2}" customWidth="1"/>`).join("")}</cols>
<sheetData><row r="1">${basliklar.map((b, c) => hucre(b, 1, c, ' s="1"')).join("")}</row>
${satirlar.map((s, i) => `<row r="${i + 2}">${s.map((v, c) => hucre(v, i + 2, c, ' s="2"')).join("")}</row>`).join("\n")}</sheetData>
<autoFilter ref="A1:${son}${satirlar.length + 1}"/></worksheet>`;
    }

    function xlsxIndir(ad, sayfalar) {
        const zip = new PizZip();
        const ns = "http://schemas.openxmlformats.org";
        zip.file("[Content_Types].xml", `${XML_BAS}<Types xmlns="${ns}/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/><Override PartName="/xl/styles.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.styles+xml"/>${sayfalar.map((_, i) => `<Override PartName="/xl/worksheets/sheet${i + 1}.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/>`).join("")}</Types>`);
        zip.file("_rels/.rels", `${XML_BAS}<Relationships xmlns="${ns}/package/2006/relationships"><Relationship Id="rId1" Type="${ns}/officeDocument/2006/relationships/officeDocument" Target="xl/workbook.xml"/></Relationships>`);
        zip.file("xl/workbook.xml", `${XML_BAS}<workbook xmlns="${ns}/spreadsheetml/2006/main" xmlns:r="${ns}/officeDocument/2006/relationships"><sheets>${sayfalar.map((s, i) => `<sheet name="${xmlEsc(s.ad)}" sheetId="${i + 1}" r:id="rId${i + 1}"/>`).join("")}</sheets></workbook>`);
        zip.file("xl/_rels/workbook.xml.rels", `${XML_BAS}<Relationships xmlns="${ns}/package/2006/relationships">${sayfalar.map((_, i) => `<Relationship Id="rId${i + 1}" Type="${ns}/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet${i + 1}.xml"/>`).join("")}<Relationship Id="rId${sayfalar.length + 1}" Type="${ns}/officeDocument/2006/relationships/styles" Target="styles.xml"/></Relationships>`);
        zip.file("xl/styles.xml", `${XML_BAS}<styleSheet xmlns="${ns}/spreadsheetml/2006/main"><fonts count="2"><font><sz val="11"/><name val="Calibri"/></font><font><b/><sz val="11"/><name val="Calibri"/></font></fonts><fills count="2"><fill><patternFill patternType="none"/></fill><fill><patternFill patternType="gray125"/></fill></fills><borders count="1"><border><left/><right/><top/><bottom/><diagonal/></border></borders><cellStyleXfs count="1"><xf numFmtId="0" fontId="0" fillId="0" borderId="0"/></cellStyleXfs><cellXfs count="3"><xf numFmtId="0" fontId="0" fillId="0" borderId="0" xfId="0"/><xf numFmtId="0" fontId="1" fillId="0" borderId="0" xfId="0" applyFont="1"/><xf numFmtId="0" fontId="0" fillId="0" borderId="0" xfId="0" applyAlignment="1"><alignment vertical="top" wrapText="1"/></xf></cellXfs><cellStyles count="1"><cellStyle name="Normal" xfId="0" builtinId="0"/></cellStyles></styleSheet>`);
        sayfalar.forEach((s, i) => zip.file(`xl/worksheets/sheet${i + 1}.xml`, sayfaXml(s.basliklar, s.satirlar)));
        const blob = zip.generate({ type: "blob", mimeType: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet", compression: "DEFLATE" });
        saveAs(blob, ad);
    }

    // Excel sayfa adı: en çok 31 karakter, []:*?/\ olmadan, benzersiz
    function sayfaAdlari(adlar) {
        const kullanilan = new Set();
        return adlar.map((a) => {
            let ad = String(a).replace(/[[\]:*?/\\]/g, " ").replace(/\s+/g, " ").trim().slice(0, 31) || "Sayfa";
            for (let n = 2; kullanilan.has(kucuk(ad)); n++) ad = `${ad.slice(0, 27)} (${n})`;
            kullanilan.add(kucuk(ad));
            return ad;
        });
    }

    function excelSayfalari(liste) {
        const kisiler = siraliKisiler(liste);
        const ozel = ["personel_ismi", "unvan_pozisyon", "bolum", "departman", "gorusmeci", "vardiya", "haftalik_gun"];
        const duz = SORULAR.filter((s) => s.tip !== "tablo" && !ozel.includes(s.id));
        const tablolar = SORULAR.filter((s) => s.tip === "tablo");
        const adlar = sayfaAdlari(["Kişiler", ...tablolar.map((s) => s.etiket.replace(/\([^)]*\)/g, " ").replace(/^[\d.\s]+/, ""))]);
        const sayfalar = [{
            ad: adlar[0],
            basliklar: ["Personel", "Ünvan", "Bölüm", "Departman", "Görüşmeci", "Vardiya", "Haftalık gün", "Form tarihi", "Durum", "Doluluk (%)", "Görev sayısı", "Aylık iş yükü (dk)", "Düzeltilmiş aylık iş yükü (dk)", "Kaynak dosya",
                ...duz.map((s) => kisaEtiket(s))],
            satirlar: kisiler.map((k) => {
                const c = k.cevaplar;
                return [k.ad, c.unvan_pozisyon, c.bolum, c.departman, c.gorusmeci, c.vardiya, c.haftalik_gun, tarihFormatlaTR(k.form_tarihi), alanDegeri(k, "durum"),
                    k.doluluk, k.gorev, Math.round(gorevYuzdeleri(c.gorevler || [], c.haftalik_gun).toplam),
                    Math.round(isYuku(k).toplam), k.kaynak,
                    ...duz.map((s) => cevapMetni(s, c[s.id], c))];
            })
        }];
        tablolar.forEach((soru, i) => {
            const gorev = soru.id === "gorevler";
            const satirlar = [];
            kisiler.forEach((k) => {
                const v = Array.isArray(k.cevaplar[soru.id]) ? k.cevaplar[soru.id] : [];
                const hesap = gorev ? gorevYuzdeleri(v, k.cevaplar.haftalik_gun) : null;
                const yuk = gorev ? isYuku(k) : null;
                v.forEach((satir, j) => {
                    const p = yuk?.satirlar[j];
                    satirlar.push([k.ad, alanDegeri(k, "departman"), ...soru.sutunlar.map((s) => tabloHucre(s, satir[s.id])),
                        ...(gorev ? [hesap.sureler[j] == null ? "" : Math.round(hesap.sureler[j]), hesap.yuzdeler[j] == null ? "" : Math.round(hesap.yuzdeler[j] * 10) / 10,
                            p?.aylik == null ? "" : Math.round(p.aylik), p?.yuzde == null ? "" : Math.round(p.yuzde * 10) / 10,
                            p ? (p.aylik == null ? `hesaba girmedi: ${p.neden}` : p.notlar.join("; ")) : ""] : [])]);
                });
            });
            sayfalar.push({
                ad: adlar[i + 1],
                basliklar: ["Kişi", "Departman", ...soru.sutunlar.map((s) => s.baslik), ...(gorev ? ["Aylık dk", "Yüzde", "Düzeltilmiş aylık dk", "Düzeltilmiş yüzde", "Panel notu"] : [])],
                satirlar
            });
        });
        return sayfalar;
    }

    // =====================================================================
    // Süreç / Risk / Verimlilik / Görev Tanımı analizleri
    // Her analiz { html, csv: { basliklar, satirlar } } döndürür.
    // =====================================================================

    // ---- ortak yardımcılar ----
    function hucre(v) {
        return v && typeof v === "object" ? v : { t: String(v ?? ""), h: esc(v ?? "") };
    }

    function tabloHtml(basliklar, satirlar, bosMetin = "Kayıt yok.") {
        return `<div class="table-wrap admin-tablo-sar"><table class="answer-table admin-tablo">
            <thead><tr>${basliklar.map((b) => `<th>${esc(b)}</th>`).join("")}</tr></thead>
            <tbody>${satirlar.length ? satirlar.map((s) => `<tr>${s.map((c) => {
                const x = hucre(c);
                return `<td${x.s ? ` class="${x.s}"` : ""}${x.st ? ` style="${x.st}"` : ""}>${x.h}</td>`;
            }).join("")}</tr>`).join("") : `<tr><td colspan="${basliklar.length}" class="admin-bos-satir">${esc(bosMetin)}</td></tr>`}</tbody>
        </table></div>`;
    }

    const csvVerisi = (basliklar, satirlar) => ({ basliklar, satirlar: satirlar.map((s) => s.map((c) => hucre(c).t)) });
    const kisiHucre = (k) => ({ t: k.ad, h: `<button type="button" class="admin-kisi-link" data-kisi-ac="${esc(k.id)}">${esc(k.ad)}</button>` });
    const kisilerHucre = (liste) => ({ t: liste.map((k) => k.ad).join(", "), h: liste.map((k) => kisiHucre(k).h).join(", ") });
    const sayiHucre = (n) => ({ t: n == null || Number.isNaN(n) ? "" : String(Math.round(n)), h: n == null || Number.isNaN(n) ? "-" : dk(n), s: "admin-sayi" });
    const etiketHucre = (metin, tur = "") => ({ t: metin, h: `<span class="admin-etiket ${tur}">${esc(metin)}</span>` });
    const altBaslik = (metin, not = "") => `<h3 class="admin-alt-baslik">${esc(metin)}${not ? ` <span class="admin-not">${esc(not)}</span>` : ""}</h3>`;
    const aylikGunu = (k) => (String(k.cevaplar.haftalik_gun ?? "").trim() === "6" ? 24 : 20);
    const tekilKisiler = (liste) => [...new Map(liste.map((k) => [k.id, k])).values()];

    // "60 dakika", "1 saat", "40 dk/işlem", "90" -> dakika
    function sureDakika(metin) {
        const m = siklikNormal(metin).match(/(\d+(?:[.,]\d+)?)\s*(saat|sa\b|dakika|dak|dk)?/);
        if (!m) return NaN;
        const n = parseFloat(m[1].replace(",", "."));
        return m[2] && m[2].startsWith("sa") ? n * 60 : n;
    }

    // Belge sıklığı: düz sayı "kez/ay" sütunudur, metin ise sıklık okuyucusundan geçer
    function aylikKez(siklik, aylikGun) {
        const t = String(siklik ?? "").trim();
        if (/^\d+(?:[.,]\d+)?$/.test(t)) return parseFloat(t.replace(",", "."));
        return siklikAylikCarpan(t, aylikGun);
    }

    // "1-2 yıl", "en az 3 yıl", "3 ay", "6 hafta" -> ay (aralıkta alt sınır)
    // isbasi: "2 yıllık eğitim ve 3-6 ay işbaşı" gibi metinlerde işbaşının yanındaki süre tercih edilir
    function sureAy(metin, isbasi = false) {
        const s = siklikNormal(metin);
        const kalip = /(\d+(?:[.,]\d+)?)\s*(?:-\s*\d+(?:[.,]\d+)?\s*)?(yil|ay|hafta|gun)/;
        const yakin = isbasi && s.match(/(\d+(?:[.,]\d+)?)\s*(?:-\s*\d+(?:[.,]\d+)?\s*)?(yil|ay|hafta|gun)[a-z]*\s+is ?basi/);
        const m = yakin || s.match(kalip);
        if (!m) return null;
        const n = parseFloat(m[1].replace(",", "."));
        return { yil: n * 12, ay: n, hafta: n / 4, gun: n / 30 }[m[2]];
    }

    const ayMetni = (ay) => (ay == null ? "-" : ay >= 12 ? `${(ay / 12).toFixed(ay % 12 ? 1 : 0).replace(".", ",")} yıl` : `${Math.round(ay * 10) / 10} ay`.replace(".", ","));

    // Serbest metinden birim adı: "Merkez İK – vardiya raporu" -> "Merkez İK"
    // "Kreşten yararlanılması için Merkez İK’ya" -> "Merkez İK"; "Teknik Servis’e" -> "Teknik Servis"
    const birimAdi = (metin) => {
        let s = String(metin ?? "").split(/\s[–—-]\s|[,(:;/]/)[0];
        const icin = s.match(/\s(?:için|icin)\s+(.+)$/i);
        if (icin) s = icin[1];
        else s = s.split(/\s(?:için|icin)(?:\s|$)/i)[0];
        return s.replace(/['’](?:y?[ae]|n?[ıiuü]n|d[ae]n|t[ae]n)\b.*$/i, "").replace(/\s+/g, " ").trim();
    };

    function birimSozlugu() {
        const goster = new Map();
        return {
            anahtar(ad) {
                const a = birimAdi(ad);
                if (!a || anlamsizMi(a)) return null;
                const k = grupAnahtari(a) || kucuk(a);
                if (!goster.has(k)) goster.set(k, a);
                return k;
            },
            ad: (k) => goster.get(k) || k
        };
    }

    // Kelime/tema sıklığı: kaç kişinin metninde geçtiği (kökün en sık yazımı gösterilir)
    const TEMA_DURAK = new Set(["icin", "olan", "olarak", "gibi", "veya", "daha", "ilgili", "gerekli", "olmasi", "yapilmasi",
        "edilmesi", "saglanmasi", "tum", "her", "bir", "yok", "var", "ile", "olmalı", "olmali", "konusunda", "sekilde", "uzerinde", "yapmak", "etmek", "kisi", "kisiler"]);
    function temaSikligi(kayitlar, adet = 12) {
        const sayac = new Map();
        kayitlar.forEach(({ k, metin }) => {
            const goruldu = new Set();
            (String(metin ?? "").toLocaleLowerCase("tr-TR").match(/[\p{L}]{4,}/gu) || []).forEach((kelime) => {
                const norm = siklikNormal(kelime);
                if (TEMA_DURAK.has(norm)) return;
                const kok = norm.slice(0, 6);
                if (goruldu.has(kok)) return;
                goruldu.add(kok);
                const m = sayac.get(kok) || { kisiler: new Set(), yazim: new Map() };
                m.kisiler.add(k.id);
                m.yazim.set(kelime, (m.yazim.get(kelime) || 0) + 1);
                sayac.set(kok, m);
            });
        });
        return [...sayac.values()].map((m) => ({
            kelime: [...m.yazim.entries()].sort((a, b) => b[1] - a[1])[0][0],
            kisi: m.kisiler.size
        })).filter((t) => t.kisi >= 2).sort((a, b) => b.kisi - a.kisi || karsilastir(a.kelime, b.kelime)).slice(0, adet);
    }

    const temaHtml = (temalar, toplam) => (temalar.length
        ? `<div class="admin-cipler">${temalar.map((t) => `<span class="admin-tema">${esc(t.kelime)} <strong>${t.kisi}</strong><span class="admin-not">/${toplam}</span></span>`).join("")}</div>`
        : `<p class="admin-not">En az iki kişide ortak geçen kelime yok.</p>`);

    // Metin anahtar kelime eşleştirme (Türkçe karakter ve büyük harf bağımsız)
    const metinNormal = (m) => ` ${siklikNormal(m).replace(/[^a-z0-9]+/g, " ")} `;
    const iceriyor = (norm, kokler) => kokler.filter((kok) => norm.includes(` ${kok}`));

    // ---- 1) bilgi akışı ----
    function akisSvg(akislar, ad) {
        if (!akislar.length) return "";
        const sol = [...new Set(akislar.map((a) => a.kaynak))];
        const sag = [...new Set(akislar.map((a) => a.hedef))];
        const satir = 28, ust = 28, W = 820, x1 = 250, x2 = W - 250;
        const H = Math.max(sol.length, sag.length) * satir + ust + 12;
        const y = (i, n) => ust + ((i + 0.5) * (H - ust - 12)) / n;
        const enBuyuk = Math.max(1, ...akislar.map((a) => a.deger));
        const kisalt = (m) => (m.length > 32 ? `${m.slice(0, 30)}…` : m);
        const cizgiler = akislar.map((a) => {
            const ya = y(sol.indexOf(a.kaynak), sol.length), yb = y(sag.indexOf(a.hedef), sag.length), orta = (x1 + x2) / 2;
            return `<path d="M${x1} ${ya} C${orta} ${ya} ${orta} ${yb} ${x2} ${yb}" fill="none" stroke="var(--primary)" stroke-opacity="0.4" stroke-width="${(1.5 + (a.deger / enBuyuk) * 10).toFixed(1)}" stroke-linecap="round"><title>${esc(`${ad(a.kaynak)} → ${ad(a.hedef)}: ${a.etiket}`)}</title></path>`;
        }).join("");
        const yazilar = sol.map((k, i) => `<text x="${x1 - 10}" y="${y(i, sol.length) + 4}" text-anchor="end">${esc(kisalt(ad(k)))}</text>`).join("")
            + sag.map((k, i) => `<text x="${x2 + 10}" y="${y(i, sag.length) + 4}">${esc(kisalt(ad(k)))}</text>`).join("");
        return `<div class="admin-svg-sar"><svg class="admin-akis" viewBox="0 0 ${W} ${H}" role="img" aria-label="Birimler arası belge akışı">
            <text x="${x1 - 10}" y="14" text-anchor="end" class="admin-svg-baslik">Gönderen</text><text x="${x2 + 10}" y="14" class="admin-svg-baslik">Alan</text>
            ${cizgiler}${yazilar}</svg></div>`;
    }

    function akisAnalizi(liste) {
        const birim = birimSozlugu();
        const akislar = new Map();
        const ekle = (kaynak, hedef, belge, k, sure, kez) => {
            const anahtar = `${kaynak}→${hedef}`;
            const a = akislar.get(anahtar) || { kaynak, hedef, belgeler: new Set(), kisiler: [], aylik: 0, hesapsiz: 0 };
            a.belgeler.add(belge);
            a.kisiler.push(k);
            const aylik = sure * kez;
            if (Number.isFinite(aylik)) a.aylik += aylik; else a.hesapsiz++;
            akislar.set(anahtar, a);
        };
        const belirsiz = birim.anahtar("(belirtilmemiş)");
        liste.forEach((k) => {
            const c = k.cevaplar, gun = aylikGunu(k);
            const kendi = birim.anahtar(grupDegeri(k, "departman")) || birim.anahtar("(departman yok)");
            (c.gelen_belgeler || []).forEach((r) => {
                const belge = String(r.belge ?? "").trim();
                if (!belge || anlamsizMi(belge)) return;
                ekle(birim.anahtar(r.bolum) || belirsiz, kendi, belge, k, sureDakika(r.sure), aylikKez(r.siklik, gun));
            });
            (c.giden_belgeler || []).forEach((r) => {
                const belge = String(r.belge ?? "").trim();
                if (!belge || anlamsizMi(belge)) return;
                ekle(kendi, birim.anahtar(r.yer_amac) || belirsiz, belge, k, sureDakika(r.sure), aylikKez(r.siklik, gun));
            });
        });
        const liste2 = [...akislar.values()].sort((a, b) => b.aylik - a.aylik || b.belgeler.size - a.belgeler.size);
        const yuk = new Map();
        liste2.forEach((a) => {
            [[a.kaynak, "cikis"], [a.hedef, "giris"]].forEach(([b, yon]) => {
                const y = yuk.get(b) || { giris: 0, cikis: 0, aylik: 0 };
                y[yon] += a.belgeler.size;
                y.aylik += a.aylik;
                yuk.set(b, y);
            });
        });
        const ciz = liste2.slice(0, 18).map((a) => ({ kaynak: a.kaynak, hedef: a.hedef, deger: a.aylik || a.belgeler.size, etiket: `${a.belgeler.size} belge, aylık ${dk(a.aylik)} dk` }));
        const basliklar = ["Gönderen", "Alan", "Belge", "Belgeler", "İşleyen kişiler", "Aylık süre (dk)"];
        const satirlar = liste2.map((a) => [birim.ad(a.kaynak), birim.ad(a.hedef), { t: String(a.belgeler.size), h: String(a.belgeler.size), s: "admin-sayi" },
            [...a.belgeler].join(" · "), kisilerHucre(tekilKisiler(a.kisiler)), sayiHucre(a.aylik)]);
        const yukSatir = [...yuk.entries()].sort((a, b) => b[1].aylik - a[1].aylik).map(([b, y]) =>
            [birim.ad(b), { t: String(y.giris), h: String(y.giris), s: "admin-sayi" }, { t: String(y.cikis), h: String(y.cikis), s: "admin-sayi" }, sayiHucre(y.aylik)]);
        return {
            html: `<p class="admin-not">${liste2.length} akış · gelen/giden belge cevaplarından; süre × aylık sıklık. Çizgi kalınlığı aylık süreyi gösterir (ilk 18 akış), üzerine gelince ayrıntı görünür.</p>
                ${akisSvg(ciz, birim.ad)}
                ${altBaslik("Birim yükü", "en çok belge alan/gönderen ve bu akışlara harcanan aylık süre")}
                ${tabloHtml(["Birim", "Gelen akış (belge)", "Giden akış (belge)", "Aylık süre (dk)"], yukSatir)}
                ${altBaslik("Tüm akışlar")}${tabloHtml(basliklar, satirlar, "Belge cevabı yok.")}`,
            csv: csvVerisi(basliklar, satirlar)
        };
    }

    // ---- 2) iş tekrarı ----
    function tekrarAnalizi(liste) {
        const satirlar = [];
        gorevGruplari(gorevSatirlari(liste), true).filter((g) => g.kisiler.length >= 2).forEach((g) => {
            satirlar.push({ tur: "Görev", konu: g.metin, yazim: g.yazim, kisiler: g.kisiler, aylik: g.aylik });
        });
        const belgeler = [];
        liste.forEach((k) => ["gelen_belgeler", "giden_belgeler"].forEach((alan) => (k.cevaplar[alan] || []).forEach((r) => {
            const ad = String(r.belge ?? "").trim();
            if (ad && !anlamsizMi(ad)) belgeler.push({ k, ad, kume: kelimeKumesi(ad), anahtar: kucuk(ad).replace(/\s+/g, " ") });
        })));
        const gruplar = [];
        belgeler.forEach((b) => {
            let g = gruplar.find((x) => x.anahtar === b.anahtar || benzerlik(x.kume, b.kume) >= 0.6);
            if (!g) { g = { anahtar: b.anahtar, kume: b.kume, ad: b.ad, uyeler: [] }; gruplar.push(g); }
            g.uyeler.push(b);
        });
        gruplar.forEach((g) => {
            const kisiler = tekilKisiler(g.uyeler.map((u) => u.k));
            if (kisiler.length >= 2) satirlar.push({ tur: "Belge", konu: g.ad, yazim: new Set(g.uyeler.map((u) => u.ad)).size, kisiler, aylik: null });
        });
        satirlar.sort((a, b) => b.kisiler.length - a.kisiler.length || (b.aylik || 0) - (a.aylik || 0));
        const basliklar = ["Tür", "Konu", "Kişi", "Yapanlar", "Birimler", "Aylık toplam (dk)"];
        const tablo = satirlar.map((s) => [etiketHucre(s.tur), { t: s.konu, h: `${esc(s.konu)}${s.yazim > 1 ? ` <span class="admin-not">(+${s.yazim - 1} benzer yazım)</span>` : ""}` },
            { t: String(s.kisiler.length), h: String(s.kisiler.length), s: "admin-sayi" }, kisilerHucre(s.kisiler),
            [...new Set(s.kisiler.map((k) => grupDegeri(k, "departman") || "-"))].join(", "), sayiHucre(s.aylik)]);
        return {
            html: `<p class="admin-not">Birden fazla kişinin yaptığı (benzer yazılmış) görevler ve işlediği belgeler. Farklı birimlerde aynı iş, mükerrer emek ya da net olmayan sorumluluk işareti olabilir.</p>
                ${tabloHtml(basliklar, tablo, "Birden fazla kişide ortak görev veya belge bulunamadı.")}`,
            csv: csvVerisi(basliklar, tablo)
        };
    }

    // ---- 3) onay zinciri ----
    const ASAMALAR = [["kontrol", "Kontrol"], ["paraf", "Paraf"], ["imza", "İmza"], ["makam", "Makam onay"]];

    function onayAnalizi(liste) {
        const onaylayan = new Map();
        const tanimsiz = [];
        const kayitsiz = [];
        liste.forEach((k) => {
            const satirlar = (k.cevaplar.kontrol_tablosu || []).filter((r) => String(r.is ?? "").trim() || String(r.amac ?? "").trim());
            if (!satirlar.length) kayitsiz.push(k);
            satirlar.forEach((r) => {
                let bulundu = false;
                ASAMALAR.forEach(([id, ad]) => {
                    const v = r[id];
                    const metin = Array.isArray(v) ? (v.includes("X") ? "X" : "") : String(v ?? "").trim();
                    if (!metin || anlamsizMi(metin)) return;
                    bulundu = true;
                    const kim = metin === "X" ? `(isim yazılmamış) ${ad}` : metin;
                    const anahtar = grupAnahtari(kim) || kucuk(kim);
                    const o = onaylayan.get(anahtar) || { ad: kim, isler: [], asama: {}, kisiler: [] };
                    o.isler.push(String(r.is ?? "").trim());
                    o.asama[ad] = (o.asama[ad] || 0) + 1;
                    o.kisiler.push(k);
                    onaylayan.set(anahtar, o);
                });
                if (!bulundu) tanimsiz.push({ k, is: String(r.is ?? "").trim(), amac: String(r.amac ?? "").trim() });
            });
        });
        const onayBaslik = ["Kontrol / onay veren", "İş sayısı", "Aşamalar", "İşleri gönderen kişiler", "İşler"];
        const onaySatir = [...onaylayan.values()].sort((a, b) => b.isler.length - a.isler.length).map((o) => [o.ad,
            { t: String(o.isler.length), h: String(o.isler.length), s: "admin-sayi" },
            Object.entries(o.asama).map(([a, n]) => `${a} ${n}`).join(", "), kisilerHucre(tekilKisiler(o.kisiler)), [...new Set(o.isler)].join(" · ")]);
        const kontrolSatir = liste.map((k) => {
            const gun = aylikGunu(k);
            let aylik = 0, hesapsiz = 0;
            const rows = (k.cevaplar.is_kontrolleri || []).filter((r) => String(r.tur ?? "").trim());
            rows.forEach((r) => {
                const v = sureDakika(r.sure) * aylikKez(r.siklik, gun);
                if (Number.isFinite(v)) aylik += v; else hesapsiz++;
            });
            return { k, adet: rows.length, aylik, hesapsiz };
        }).filter((x) => x.adet).sort((a, b) => b.aylik - a.aylik).map((x) => [kisiHucre(x.k), grupDegeri(x.k, "departman") || "-",
            { t: String(x.adet), h: String(x.adet), s: "admin-sayi" }, sayiHucre(x.aylik), { t: String(x.hesapsiz), h: x.hesapsiz ? String(x.hesapsiz) : "-", s: "admin-sayi" }]);
        return {
            html: `${altBaslik("Onay yükü", "3.6 kontrol tablosundan; kimde onay yığılıyor")}
                ${tabloHtml(onayBaslik, onaySatir, "Kontrol tablosu cevabı yok.")}
                ${altBaslik("Kontrol edeni belirtilmemiş işler", `${tanimsiz.length} iş`)}
                ${tabloHtml(["Kişi", "Yapılan iş", "Kontrol amacı"], tanimsiz.map((t) => [kisiHucre(t.k), t.is || "-", t.amac || "-"]), "Hepsinde kontrol eden belirtilmiş.")}
                ${kayitsiz.length ? `<p class="admin-not">Kontrol tablosu hiç doldurulmamış: ${kayitsiz.map((k) => kisiHucre(k).h).join(", ")}</p>` : ""}
                ${altBaslik("Kişinin yaptığı kontrollerin aylık süresi", "3.2 cevaplarından; süre × sıklık")}
                ${tabloHtml(["Kişi", "Departman", "Kontrol sayısı", "Aylık süre (dk)", "Hesaplanamayan"], kontrolSatir, "Kontrol cevabı yok.")}`,
            csv: csvVerisi(onayBaslik, onaySatir)
        };
    }

    // ---- 4) yedeklilik ----
    const YOK_DEGER = /^(yok|yoktur|hayir|hayır|bulunmuyor|bulunmamaktadir|-|\.+)\.?$/i;

    function yedekAnalizi(liste) {
        const satirlar = liste.map((k) => {
            const c = k.cevaplar;
            const yedekler = (Array.isArray(c.vekalet_eden) ? c.vekalet_eden : []).map((s) => String(s).trim()).filter((s) => s && !YOK_DEGER.test(s));
            const kayitli = liste.filter((d) => d.id !== k.id && yedekler.some((y) => {
                const ynorm = metinNormal(y);
                const parcalar = adAnahtari(d.ad).split(" ").filter((p) => p.length >= 3);
                return parcalar.filter((p) => ynorm.includes(` ${p} `)).length >= Math.min(2, parcalar.length);
            }));
            const gorevler = Array.isArray(c.gorevler) ? c.gorevler : [];
            const surekli = gorevler.filter((g) => g.sa === "S").length;
            const yuk = isYuku(k);
            const aylik = yuk.toplam;
            const bagli = (sayiyaCevir(c.dogrudan_sayi) || 0) + (sayiyaCevir(c.dolayli_sayi) || 0);
            const ayniUnvan = sayiyaCevir(c.ayni_unvan_sayisi);
            let risk = "Düşük", neden = [];
            if (!yedekler.length) {
                risk = "Orta";
                neden.push("vekâlet eden yok");
                if (surekli >= 5 || bagli > 0 || ayniUnvan === 0) {
                    risk = "Yüksek";
                    if (surekli >= 5) neden.push(`${surekli} sürekli görev`);
                    if (bagli > 0) neden.push(`${bagli} bağlı personel`);
                    if (ayniUnvan === 0) neden.push("aynı ünvanda başka kimse yok");
                }
            }
            return { k, yedekler, kayitli, surekli, aylik, oran: yuk.hesaplanan ? yuk.oran : null, bagli, ayniUnvan: c.ayni_unvan_sayisi, risk, neden };
        });
        const sira = { "Yüksek": 0, "Orta": 1, "Düşük": 2 };
        satirlar.sort((a, b) => sira[a.risk] - sira[b.risk] || b.surekli - a.surekli);
        const basliklar = ["Kişi", "Ünvan", "Risk", "Vekâlet eden", "Yedeği panelde", "Sürekli görev", "Bağlı personel", "Aynı ünvanda", "Neden"];
        const tablo = satirlar.map((s) => [kisiHucre(s.k), alanDegeri(s.k, "unvan_pozisyon") || "-",
            etiketHucre(s.risk, s.risk === "Yüksek" ? "kirmizi" : s.risk === "Orta" ? "" : "yesil"),
            s.yedekler.join(" · ") || "-", s.kayitli.length ? kisilerHucre(s.kayitli) : "-",
            { t: String(s.surekli), h: String(s.surekli), s: "admin-sayi" }, { t: String(s.bagli), h: s.bagli ? String(s.bagli) : "-", s: "admin-sayi" },
            String(s.ayniUnvan ?? "").trim() || "-", s.neden.join(", ") || "-"]);
        const yuksek = satirlar.filter((s) => s.risk === "Yüksek").length;
        return {
            html: `<p class="admin-not">${yuksek} kişi yüksek riskte. Vekâlet edeni olmayan ve çok sayıda sürekli görevi, bağlı personeli ya da aynı ünvanda eşi olmayan pozisyonlar "bu kişi yokken iş durur" riskini taşır.</p>
                ${tabloHtml(basliklar, tablo)}`,
            csv: csvVerisi(basliklar, tablo)
        };
    }

    // ---- 5) hata ve kontrol boşluğu ----
    const FARK_EDEN = [["kendisi", "Kendisi"], ["esit", "Eşit düzey"], ["ust", "Üst düzey"], ["birim", "Diğer birim"], ["disi", "Kurum dışı"]];
    const isaretli = (v) => (Array.isArray(v) ? v.includes("X") : String(v ?? "").trim() === "X");

    function hataAnalizi(liste) {
        const hatalar = [];
        const dagilim = Object.fromEntries(FARK_EDEN.map(([id]) => [id, 0]));
        liste.forEach((k) => (k.cevaplar.olasi_hatalar || []).forEach((r) => {
            const hata = String(r.hata ?? "").trim();
            if (!hata || anlamsizMi(hata)) return;
            const eden = FARK_EDEN.filter(([id]) => isaretli(r[id]));
            eden.forEach(([id]) => dagilim[id]++);
            const bulgu = [];
            if (!eden.length) bulgu.push(["Fark eden belirtilmemiş", ""]);
            else if (eden.length === 1 && eden[0][0] === "kendisi") bulgu.push(["Yalnızca kendisi fark eder", "kirmizi"]);
            if (isaretli(r.disi)) bulgu.push(["Kurum dışına yansıyor", "kirmizi"]);
            if (isaretli(r.ghayir)) bulgu.push(["Giderilemez", "kirmizi"]);
            hatalar.push({ k, hata, eden: eden.map(([, ad]) => ad), sorun: String(r.sorun ?? "").trim(), bulgu });
        }));
        hatalar.sort((a, b) => b.bulgu.length - a.bulgu.length);
        const toplam = hatalar.length;
        const enBuyuk = Math.max(1, ...Object.values(dagilim));
        const dagilimHtml = `<div class="admin-dagilim">${FARK_EDEN.map(([id, ad]) => `<div class="admin-dagilim-satir admin-dagilim-sabit" title="${esc(ad)}: ${dagilim[id]} hata">
            <span class="admin-dagilim-etiket">${esc(ad)}</span><span class="admin-dagilim-iz"><span class="admin-dagilim-bar" style="width:${(dagilim[id] / enBuyuk) * 100}%"></span></span>
            <span class="admin-dagilim-sayi">${dagilim[id]} · %${toplam ? Math.round((dagilim[id] / toplam) * 100) : 0}</span></div>`).join("")}</div>`;
        const etki = new Map();
        const birim = birimSozlugu();
        liste.forEach((k) => (k.cevaplar.etkilenenler || []).forEach((r) => {
            const b = birim.anahtar(r.bolum);
            if (!b || !String(r.is ?? "").trim()) return;
            const e = etki.get(b) || { adet: 0, kisiler: [], ornek: [] };
            e.adet++;
            e.kisiler.push(k);
            if (e.ornek.length < 3) e.ornek.push(`${String(r.is).trim()}${r.nasil ? ` (${String(r.nasil).trim()})` : ""}`);
            etki.set(b, e);
        }));
        const basliklar = ["Kişi", "Olası hata", "Fark eden", "Yol açtığı sorun", "Bulgu"];
        const tablo = hatalar.map((h) => [kisiHucre(h.k), h.hata, h.eden.join(", ") || "-", h.sorun || "-",
            { t: h.bulgu.map((b) => b[0]).join(", "), h: h.bulgu.map(([m, t]) => etiketHucre(m, t).h).join(" ") || "-" }]);
        return {
            html: `${altBaslik("Hatayı kim fark ediyor", `${toplam} olası hata`)}${dagilimHtml}
                ${altBaslik("Kontrol boşlukları", "yalnızca kişinin kendisinin fark edebildiği, kurum dışına yansıyan ya da giderilemeyen hatalar önce")}
                ${tabloHtml(basliklar, tablo, "Olası hata cevabı yok.")}
                ${altBaslik("Yanlış işten etkilenen birimler", "8.4 cevaplarından")}
                ${tabloHtml(["Etkilenen birim / kişi", "Kaç iş", "Bildiren", "Örnekler"], [...etki.entries()].sort((a, b) => b[1].adet - a[1].adet).map(([b, e]) =>
                    [birim.ad(b), { t: String(e.adet), h: String(e.adet), s: "admin-sayi" }, kisilerHucre(tekilKisiler(e.kisiler)), e.ornek.join(" · ")]), "Etkilenen cevabı yok.")}`,
            csv: csvVerisi(basliklar, tablo)
        };
    }

    // ---- 6) yetki uyumu ----
    function yetkiAnalizi(liste) {
        const yetkiSoru = SORULAR.find((s) => s.id === "yetkiler");
        const secenekler = (yetkiSoru?.secenekler || []).filter((s) => s.deger !== "y_diger");
        const kisiler = siraliKisiler(liste);
        const matrisSatir = kisiler.map((k) => [kisiHucre(k), alanDegeri(k, "unvan_pozisyon") || "-",
            ...secenekler.map((s) => {
                const var_ = (k.cevaplar.yetkiler || []).includes(s.deger);
                return { t: var_ ? "X" : "", h: var_ ? "X" : "", s: `admin-sayi${var_ ? " admin-dolu" : ""}` };
            }),
            { t: String((k.cevaplar.yetkiler || []).length), h: String((k.cevaplar.yetkiler || []).length), s: "admin-sayi" }]);
        const toplamSatir = [{ t: "Toplam", h: "<strong>Toplam</strong>" }, "",
            ...secenekler.map((s) => { const n = kisiler.filter((k) => (k.cevaplar.yetkiler || []).includes(s.deger)).length; return { t: String(n), h: `<strong>${n}</strong>`, s: "admin-sayi" }; }), ""];
        const eksik = kisiler.filter((k) => !bosMu(k.cevaplar.gereken_yetkiler) && !YOK_DEGER.test(String(k.cevaplar.gereken_yetkiler).trim()) && !anlamsizMi(k.cevaplar.gereken_yetkiler));
        const eksikBaslik = ["Kişi", "Ünvan", "Olması gereken yetkiler (2.3)", "Yapılamayan işler (5.2)", "Mevcut yetkiler (2.2)"];
        const eksikSatir = eksik.map((k) => [kisiHucre(k), alanDegeri(k, "unvan_pozisyon") || "-", String(k.cevaplar.gereken_yetkiler).trim(),
            String(k.cevaplar.yapilamayan_isler ?? "").trim() || "-", String(k.cevaplar.mevcut_yetkiler ?? "").trim() || "-"]);
        const temalar = temaSikligi(eksik.map((k) => ({ k, metin: `${k.cevaplar.gereken_yetkiler} ${k.cevaplar.yapilamayan_isler || ""}` })));
        return {
            html: `${altBaslik("Yetki eksikliği belirtenler", `${eksik.length} / ${liste.length} kişi`)}
                ${temaHtml(temalar, eksik.length)}
                ${tabloHtml(eksikBaslik, eksikSatir, "Kimse ek yetki ihtiyacı belirtmemiş.")}
                ${altBaslik("Yetki matrisi", "3.7'de işaretlenen yetkiler")}
                ${tabloHtml(["Kişi", "Ünvan", ...secenekler.map((s) => s.etiket), "Toplam"], [...matrisSatir, toplamSatir])}`,
            csv: csvVerisi(eksikBaslik, eksikSatir)
        };
    }

    // ---- 6b) görev çakışması, sorumluluk netliği ve yetki dışı işler ----
    // Birden çok birimde yürütülebilen destek işleri. Kökler Türkçe karaktersiz, kelime başıyla eşleşir.
    // Görev tablosu (2.1), iş tanımı dışındaki işler (10) ve yapılmaması gereken işler (5.1) taranır.
    const ORTAK_ISLER = [
        { ad: "İrsaliye kesimi ve takibi", kokler: ["irsaliye"] },
        { ad: "Etiket basımı ve hazırlığı", kokler: ["etiket"] },
        { ad: "Tır / araç yükleme ve indirme", kokler: ["tir yuk", "tir indir", "tira yuk", "yukleme", "indirme"] },
        { ad: "Depo / stok sayımı", kokler: ["sayim"] },
        { ad: "Kıyafet, çizme ve KKD dağıtımı", kokler: ["kiyafet", "cizme", "eldiven", "kkd"] },
        { ad: "İlk yardım ve sağlık takibi", kokler: ["ilk yardim", "ilkyardim", "pansuman", "yara band", "tansiyon", "saglik tarama"] },
        { ad: "İSG süreçleri", kokler: ["isg", "tatbikat", "yangin"] },
        { ad: "Personel izin ve devamsızlık takibi", kokler: ["izin kag", "izin belge", "izin takip", "izin form", "izinleri", "devamsiz"] },
        { ad: "İş kazası / disiplin tutanakları", kokler: ["kazasi tutana", "kaza tutana", "devamsizlik tutana", "uyari tutana", "olay tutana", "savunma"] },
        { ad: "Temizlik takibi ve kontrolü", kokler: ["temizlik takib", "temizlik kontrol", "temizligin takib", "temizligin kontrol", "temizlik denet", "pazar temizli", "temizlik organiz", "temizliginin organiz"] },
        { ad: "Strafor açma ve temini", kokler: ["strafor"] },
        { ad: "Arıza bildirimi ve müdahalesi", kokler: ["ariza"] },
        { ad: "Forklift kullanımı", kokler: ["forklift"] },
        { ad: "Mühür işlemleri", kokler: ["muhur"] },
        { ad: "Barkodlama", kokler: ["barkod"] },
        { ad: "Başka bir amirin / alanın yerine bakma", kokler: ["yerine bak", "vardiyaya bak", "alana bak", "vardiya amirlig"] }
    ];
    const TANIMSIZ_IFADE = /tanim\w* (yok|bilmiyor)|ne oldugunu bilmiyor/;
    const kadroVar = (m) => /\p{L}{3}/u.test(String(m ?? ""));

    function isParcalari(k) {
        const c = k.cevaplar, p = [];
        (c.gorevler || []).forEach((g) => { if (varMi(g.gorev)) p.push({ kaynak: "gorev", metin: String(g.gorev).trim() }); });
        String(c.harici_isler ?? "").split(/\n|;/).map((x) => x.trim())
            .filter((x) => varMi(x) && x.length > 3 && !TANIMSIZ_IFADE.test(metinNormal(x)))
            .forEach((m) => p.push({ kaynak: "harici", metin: m }));
        tabloSatirlari(c, "yapilmamasi", "is").forEach((r) => p.push({ kaynak: "yapilmamasi", metin: String(r.is).trim(), kadro: String(r.kadro ?? "").trim(), neden: String(r.neden ?? "").trim() }));
        return p;
    }

    // Ortak hesap: panel görünümü, yönetim raporu ve sunum aynı sonucu kullanır
    function gorevNetligi(liste) {
        const birim = kisiBirimleri(liste);
        const parcalar = new Map(liste.map((k) => [k.id, isParcalari(k)]));
        const isler = ORTAK_ISLER.map((t) => {
            const uyeler = [];
            liste.forEach((k) => parcalar.get(k.id).forEach((x) => { if (iceriyor(metinNormal(x.metin), t.kokler).length) uyeler.push({ k, ...x }); }));
            const kisiler = tekilKisiler(uyeler.map((u) => u.k));
            const birimler = new Map();
            kisiler.forEach((k) => { const b = birim.get(k.id); if (!birimler.has(b.ana)) birimler.set(b.ana, new Set()); if (b.alt) birimler.get(b.ana).add(b.alt); });
            return {
                ad: t.ad, uyeler, kisiler,
                unvan: new Set(kisiler.map((k) => grupDegeri(k, "unvan_pozisyon") || "-")).size,
                birimSayisi: new Set(kisiler.map((k) => birim.get(k.id).alt || birim.get(k.id).ana)).size,
                bolumler: [...birimler.entries()].sort((a, b) => karsilastir(a[0], b[0])).map(([a, alt]) => (alt.size ? `${a} (${[...alt].sort(karsilastir).join(", ")})` : a)),
                disari: tekilKisiler(uyeler.filter((u) => u.kaynak !== "gorev").map((u) => u.k)),
                // Önerilen sahip: kadro adı gibi kısa cevaplar (uzun açıklamalar alınmaz)
                kadrolar: enSik(uyeler.filter((u) => u.kaynak === "yapilmamasi" && kadroVar(u.kadro) && u.kadro.length <= 40).map((u) => u.kadro))
            };
        // Çakışma: en az iki kişi, iki farklı ünvan ve iki farklı bölüm / alt bölüm
        }).filter((x) => x.kisiler.length >= 2 && x.unvan >= 2 && x.birimSayisi >= 2)
            .sort((a, b) => b.birimSayisi - a.birimSayisi || b.kisiler.length - a.kisiler.length || karsilastir(a.ad, b.ad));
        const tartismali = isler.filter((x) => x.disari.length);
        const harici = liste.filter((k) => parcalar.get(k.id).some((x) => x.kaynak === "harici"));
        const hariciMadde = liste.flatMap((k) => parcalar.get(k.id).filter((x) => x.kaynak === "harici").map((x) => ({ k, ...x })));
        const yapilmamasi = liste.flatMap((k) => parcalar.get(k.id).filter((x) => x.kaynak === "yapilmamasi").map((x) => ({ k, ...x })));
        const sahipsiz = yapilmamasi.filter((x) => !kadroVar(x.kadro));
        const tanimsiz = liste.filter((k) => TANIMSIZ_IFADE.test(metinNormal(Object.values(k.cevaplar).filter((x) => typeof x === "string").join(" "))));
        const talimat = liste.map((k) => ({ k, kaynak: (k.cevaplar.diger_iletisim || []).filter((r) => varMi(r.kisi) || varMi(r.pozisyon)) }))
            .filter((x) => x.kaynak.length >= 3).sort((a, b) => b.kaynak.length - a.kaynak.length);
        const yetkiIsteyen = liste.filter((k) => varMi(k.cevaplar.gereken_yetkiler));
        const kontrolsuz = liste.flatMap((k) => (k.cevaplar.kontrol_tablosu || []).filter((r) => (varMi(r.is) || varMi(r.amac))
            && !["kontrol", "paraf", "imza", "makam"].some((x) => (Array.isArray(r[x]) ? r[x].length : varMi(r[x])))).map((r) => ({ k, is: String(r.is ?? r.amac ?? "").trim() })));
        // Tanımı dışında yapılan işlerin konuları (10 ve 5.1)
        const disKonu = ORTAK_ISLER.map((t) => [t.ad, tekilKisiler([...hariciMadde, ...yapilmamasi].filter((x) => iceriyor(metinNormal(x.metin), t.kokler).length).map((x) => x.k)).length])
            .filter(([, n]) => n).sort((a, b) => b[1] - a[1]);
        const bolumSatir = anaBolumGruplari(liste).map(([b, ks]) => {
            const ids = new Set(ks.map((k) => k.id));
            return [b, ks.length, harici.filter((k) => ids.has(k.id)).length, yapilmamasi.filter((x) => ids.has(x.k.id)).length,
                talimat.filter((x) => ids.has(x.k.id)).length, yetkiIsteyen.filter((k) => ids.has(k.id)).length];
        });
        return { isler, tartismali, harici, hariciMadde, yapilmamasi, sahipsiz, tanimsiz, talimat, yetkiIsteyen, kontrolsuz, disKonu, bolumSatir, birim };
    }

    function netlikAnalizi(liste) {
        const nt = gorevNetligi(liste);
        const sayi = (n) => ({ t: String(n), h: n ? String(n) : "-", s: "admin-sayi" });
        const basliklar = ["İş", "Kişi", "Ünvan", "Bölüm (alt bölüm)", "Tanımı dışında yaptığını belirten", "Çalışanların önerdiği sahip", "Yapanlar", "Örnek ifadeler"];
        const tablo = nt.isler.map((x) => [{ t: x.ad, h: `<strong>${esc(x.ad)}</strong>` }, sayi(x.kisiler.length), sayi(x.unvan), x.bolumler.join(", "),
            x.disari.length ? kisilerHucre(x.disari) : "-", x.kadrolar.slice(0, 3).join(" / ") || "-", kisilerHucre(x.kisiler),
            [...new Set(x.uyeler.map((u) => metinKisalt(u.metin, 70)))].slice(0, 3).join(" · ")]);
        const birimAd = (k) => { const b = nt.birim.get(k.id); return b.alt ? `${b.ana} / ${b.alt}` : b.ana; };
        return {
            html: `<p class="admin-not">Görev tablosu (2.1), iş tanımı dışındaki işler (10) ve yapılmaması gereken işler (5.1) birlikte taranır. Bir iş, en az iki farklı ünvan
                    ve iki farklı bölüm / alt bölümde geçiyorsa listelenir. Aynı ünvandaki kişilerin ortak işi çakışma sayılmaz.</p>
                ${altBaslik("Birden fazla birimde yürütülen işler", `${nt.isler.length} iş · ${nt.tartismali.length} tanesinde yapanlardan biri "tanımım dışında" diyor`)}
                ${tabloHtml(basliklar, tablo, "Birden fazla bölümde yürütülen ortak iş bulunamadı.")}
                ${altBaslik("Sorumluluğu net tanımlanmamış işler")}
                <ul class="admin-liste">
                    <li>${nt.sahipsiz.length} iş "yapılmaması gereken" olarak yazılmış ama kimin yapması gerektiği belirtilmemiş (5.1).</li>
                    <li>${nt.kontrolsuz.length} işin kontrol / onay edeni yok (3.6; ayrıntı Süreç > Onay zinciri).</li>
                    <li>${nt.tanimsiz.length} kişi iş tanımının olmadığını ya da bilmediğini söylüyor${nt.tanimsiz.length ? `: ${nt.tanimsiz.map((k) => kisiHucre(k).h).join(", ")}` : ""}.</li>
                    <li>${nt.talimat.length} kişi bağlı olduğu amir dışında en az 3 kişiden talimat alıyor (aşağıda).</li>
                </ul>
                ${tabloHtml(["Kişi", "Ünvan", "Yapılmaması gereken iş", "Yapılma nedeni"], nt.sahipsiz.map((x) => [kisiHucre(x.k), alanDegeri(x.k, "unvan_pozisyon") || "-", x.metin, x.neden || "-"]),
                    "Sahibi belirtilmemiş iş yok.")}
                ${altBaslik("Yetki ve sorumluluk dışında yürütülen işler", `${nt.harici.length} kişi iş tanımı dışında iş yapıyor · ${nt.yapilmamasi.length} yapılmaması gereken iş`)}
                ${tabloHtml(["Bölüm", "Kişi", "İş tanımı dışında iş yapan", "Yapılmaması gereken iş (madde)", "3+ kişiden talimat alan", "Ek yetki isteyen"],
                    nt.bolumSatir.map((r) => [{ t: r[0], h: `<strong>${esc(r[0])}</strong>` }, ...r.slice(1).map(sayi)]))}
                ${nt.disKonu.length ? `<p class="admin-not">Tanımı dışında yapılan işlerde sık geçen konular (kişi): ${esc(nt.disKonu.slice(0, 8).map(([a, n]) => `${a} (${n})`).join(", "))}</p>` : ""}
                ${tabloHtml(["Kişi", "Ünvan", "Bölüm", "İş tanımı dışında yaptığı iş (10)"], nt.hariciMadde.map((x) => [kisiHucre(x.k), alanDegeri(x.k, "unvan_pozisyon") || "-", birimAd(x.k), x.metin]),
                    "İş tanımı dışında iş belirten yok.")}
                ${altBaslik("Amiri dışında çok kişiden talimat alanlar", "en az 3 kişi; komuta birliği zayıf")}
                ${tabloHtml(["Kişi", "Ünvan", "Bağlı olduğu amir", "Talimat aldığı kişi sayısı", "Pozisyonlar"], nt.talimat.map((x) => [kisiHucre(x.k), alanDegeri(x.k, "unvan_pozisyon") || "-",
                    String(x.k.cevaplar.ust_amir_ismi ?? "").trim() || "-", sayi(x.kaynak.length), [...new Set(x.kaynak.map((r) => String(r.pozisyon ?? "").trim()).filter(varMi))].join(", ") || "-"]),
                    "Amiri dışında 3 ya da daha fazla kişiden talimat alan yok.")}`,
            csv: csvVerisi(basliklar, tablo)
        };
    }

    // ---- 7, 8) görev sınıflandırma ----
    // Kökler Türkçe karaktersiz ve küçük harf; kelimenin başıyla eşleşir.
    const KATEGORILER = [
        { id: "plan", ad: "Planlama / yönlendirme", kokler: ["plan", "program", "organiz", "yonlendir", "gorevlendir", "oncelik", "dagit"] },
        { id: "kontrol", ad: "Kontrol / denetim", kokler: ["kontrol", "denet", "takip", "dogrula", "incele", "onay", "uygunlu", "teyit"] },
        { id: "rapor", ad: "Raporlama / analiz", kokler: ["rapor", "analiz", "hesapla", "olcum", "verim", "turnover", "istatist"] },
        { id: "iletisim", ad: "İletişim / koordinasyon", kokler: ["mail", "ilet", "bildir", "gorus", "toplanti", "brief", "koordin", "gonder", "telefon", "cevapla", "bilgilendir"] },
        { id: "veri", ad: "Veri / evrak işlemi", kokler: ["isle", "giris", "kayit", "excel", "pdks", "puantaj", "evrak", "belge", "form", "tara", "arsiv", "dosya", "imzalat", "tahakkuk", "hakedis", "fatura", "guncelle", "tablo"] },
        { id: "operasyon", ad: "Üretim / saha operasyonu", kokler: ["uretim", "saha", "temiz", "paket", "kesim", "sevkiyat", "yukle", "depo", "hat", "makine", "barkod", "numune", "dondur", "glaze", "etiket"] },
        { id: "personel", ad: "Personel / eğitim", kokler: ["egitim", "oryantasyon", "personel", "izin", "mulakat", "disiplin", "savunma", "ise al"] }
    ];
    const DIGER_KATEGORI = { id: "diger", ad: "Diğer" };
    const OTOMASYON_KOKLERI = ["isle", "giris", "kayit", "excel", "pdks", "puantaj", "tara", "arsiv", "dosyala", "mail", "ilet", "gonder", "form", "tablo", "liste", "guncelle", "imzalat", "cikti", "aktar", "sisteme", "olustur", "hesapla"];

    // Zamanın iş türlerine dağılımı: her görevin kişinin zamanındaki payı (kişi başı toplam %100), kişiler eşit ağırlıkta.
    // "Diğer" (bir türe bağlanamayan) dönen listede yoktur.
    function zamanProfili(ks) {
        const kategoriler = [...KATEGORILER, DIGER_KATEGORI];
        const pay = Object.fromEntries(kategoriler.map((x) => [x.id, 0]));
        let toplam = 0;
        ks.forEach((k) => {
            const y = isYuku(k);
            (k.cevaplar.gorevler || []).forEach((g, i) => {
                const yz = y.satirlar[i]?.yuzde;
                if (yz == null || y.satirlar[i]?.aylik == null) return;
                const kat = gorevKategorileri(String(g.gorev ?? ""));
                kat.forEach((x) => { pay[x.id] += yz / kat.length; });
                toplam += yz;
            });
        });
        return kategoriler.map((x) => ({ ad: x.ad, oran: toplam ? pay[x.id] / toplam : 0 })).filter((x) => x.ad !== DIGER_KATEGORI.ad).sort((a, b) => b.oran - a.oran);
    }

    function gorevKategorileri(metin) {
        const n = metinNormal(metin);
        const bulunan = KATEGORILER.filter((kat) => iceriyor(n, kat.kokler).length);
        return bulunan.length ? bulunan : [DIGER_KATEGORI];
    }

    function otomasyonAnalizi(liste) {
        const satirlar = gorevSatirlari(liste).map((s) => ({ ...s, ipucu: iceriyor(metinNormal(s.metin), OTOMASYON_KOKLERI) }))
            .filter((s) => s.ipucu.length >= 2).sort((a, b) => (b.aylik ?? 0) - (a.aylik ?? 0));
        const toplamIs = liste.reduce((t, k) => t + kisiAylik(k), 0);
        const adayToplam = satirlar.reduce((t, s) => t + (s.aylik || 0), 0);
        const birim = new Map();
        satirlar.forEach((s) => {
            const b = grupDegeri(s.kisi, "departman") || "(departman yok)";
            const x = birim.get(b) || { aylik: 0, adet: 0, kisiler: [] };
            x.aylik += s.aylik || 0;
            x.adet++;
            x.kisiler.push(s.kisi);
            birim.set(b, x);
        });
        const birimToplam = (b) => liste.filter((k) => (grupDegeri(k, "departman") || "(departman yok)") === b)
            .reduce((t, k) => t + kisiAylik(k), 0);
        const basliklar = ["Görev", "Kişi", "Departman", "Aylık süre (dk)", "Aylık saat", "İpuçları"];
        const tablo = satirlar.map((s) => [s.metin, kisiHucre(s.kisi), grupDegeri(s.kisi, "departman") || "-", sayiHucre(s.aylik),
            { t: s.aylik == null ? "" : (s.aylik / 60).toFixed(1), h: s.aylik == null ? "-" : (s.aylik / 60).toFixed(1).replace(".", ","), s: "admin-sayi" }, s.ipucu.join(", ")]);
        return {
            html: `<div class="admin-vurgu-kutu"><strong>Ayda yaklaşık ${dk(adayToplam / 60)} saat</strong> tekrarlayan veri, evrak ve iletim işi var
                (toplam iş yükünün %${toplamIs ? Math.round((adayToplam / toplamIs) * 100) : 0}'i). Bu görevler sisteme entegrasyon, ortak dosya ya da form otomasyonu için adaydır.</div>
                <p class="admin-not">Görev metninde en az iki ipucu (işleme, Excel, PDKS, tarama, mail ile iletme, form, tablo…) geçen görevler. Sınıflandırma kelimeye dayalıdır, gözden geçirin.</p>
                ${altBaslik("Departmana göre")}
                ${tabloHtml(["Departman", "Aday görev", "Aylık saat", "Departman iş yükündeki payı", "Kişiler"], [...birim.entries()].sort((a, b) => b[1].aylik - a[1].aylik).map(([b, x]) => {
                    const t = birimToplam(b);
                    return [b, { t: String(x.adet), h: String(x.adet), s: "admin-sayi" }, { t: (x.aylik / 60).toFixed(1), h: (x.aylik / 60).toFixed(1).replace(".", ","), s: "admin-sayi" },
                        { t: t ? String(Math.round((x.aylik / t) * 100)) : "", h: t ? `%${Math.round((x.aylik / t) * 100)}` : "-", s: "admin-sayi" }, kisilerHucre(tekilKisiler(x.kisiler))];
                }), "Aday görev bulunamadı.")}
                ${altBaslik("Aday görevler")}${tabloHtml(basliklar, tablo, "Aday görev bulunamadı.")}`,
            csv: csvVerisi(basliklar, tablo)
        };
    }

    // Isı tablosu hücresi: tek renk tonu, değer metni her zaman yazılı
    const isiHucre = (oran) => ({
        t: oran == null ? "" : String(Math.round(oran)),
        h: oran ? `%${Math.round(oran)}` : "-",
        s: "admin-sayi",
        st: oran ? `background: rgba(37, 99, 235, ${(0.06 + (oran / 100) * 0.5).toFixed(2)})` : ""
    });

    function profilAnalizi(liste) {
        const kategoriler = [...KATEGORILER, DIGER_KATEGORI];
        const profil = (kisiler) => {
            const dkler = Object.fromEntries(kategoriler.map((k) => [k.id, 0]));
            let toplam = 0;
            gorevSatirlari(kisiler).forEach((s) => {
                if (s.aylik == null) return;
                const kat = gorevKategorileri(s.metin);
                kat.forEach((k) => { dkler[k.id] += s.aylik / kat.length; });
                toplam += s.aylik;
            });
            return { dkler, toplam };
        };
        const satir = (ad, p, ilkHucre) => [ilkHucre || ad, sayiHucre(p.toplam / 60),
            ...kategoriler.map((k) => isiHucre(p.toplam ? (p.dkler[k.id] / p.toplam) * 100 : null))];
        const basliklar = ["Kişi", "Aylık saat", ...kategoriler.map((k) => k.ad)];
        const kisiSatir = siraliKisiler(liste).map((k) => satir(k.ad, profil([k]), kisiHucre(k)));
        const gruplar = new Map();
        liste.forEach((k) => { const g = grupDegeri(k, "departman") || "(departman yok)"; if (!gruplar.has(g)) gruplar.set(g, []); gruplar.get(g).push(k); });
        const grupSatir = [...gruplar.entries()].sort((a, b) => b[1].length - a[1].length).map(([g, ks]) => satir(`${g} (${ks.length})`, profil(ks)));
        return {
            html: `<p class="admin-not">Görevlerin aylık süresi, metnindeki anahtar kelimelere göre kategorilere dağıtılır (birden çok kategoriye uyan görev eşit bölünür). Koyu hücre, zamanın büyük kısmının o işe gittiğini gösterir.</p>
                ${altBaslik("Departman profili")}${tabloHtml(["Departman", "Aylık saat", ...kategoriler.map((k) => k.ad)], grupSatir)}
                ${altBaslik("Kişi profili")}${tabloHtml(basliklar, kisiSatir)}`,
            csv: csvVerisi(basliklar, kisiSatir)
        };
    }

    // ---- 9) sistem matrisi ----
    const SISTEM_ESANLAM = [
        [/^(e ?posta|e-posta|mail|mail programi|outlook|ms outlook|eposta)$/, "E-posta / Outlook"],
        [/^(excel|ms excel|microsoft excel)$/, "Excel"],
        [/^(word|ms word)$/, "Word"],
        [/^(ms office|office programlari|office|microsoft office)/, "MS Office"],
        [/^(whatsapp|whatsaap|whatsap|watsap)/, "WhatsApp"],
        [/^pdks/, "PDKS"],
        [/^fts/, "FTS"]
    ];
    function sistemAdi(ham) {
        const n = siklikNormal(ham).replace(/[^a-z0-9 -]+/g, " ").replace(/\s+/g, " ").trim();
        if (!n || YOK_DEGER.test(n)) return null;
        const es = SISTEM_ESANLAM.find(([re]) => re.test(n));
        return es ? es[1] : ham.replace(/\s+/g, " ").trim();
    }
    const SISTEM_IZI = [["excel", "Excel"], ["pdks", "PDKS"], ["fts", "FTS"], ["mail", "E-posta / Outlook"], ["outlook", "E-posta / Outlook"], ["netsis", "Netsis"], ["kimlik bildirim", "Kimlik Bildirim Sistemi"], ["whatsapp", "WhatsApp"], ["erp", "ERP"], ["sap", "SAP"]];

    function sistemAnalizi(liste) {
        const kullanim = new Map();
        liste.forEach((k) => {
            const kaynak = [...(k.cevaplar.sistemler || []), ...(k.cevaplar.gorevler || []).flatMap((g) => (g.d_sistem || []).map((d) => d.tanim))];
            kaynak.flatMap(listeMaddeleri).map(sistemAdi).filter(Boolean).forEach((s) => {
                const anahtar = kucuk(s);
                const x = kullanim.get(anahtar) || { ad: s, kisiler: new Set() };
                x.kisiler.add(k.id);
                kullanim.set(anahtar, x);
            });
        });
        const sistemler = [...kullanim.values()].sort((a, b) => b.kisiler.size - a.kisiler.size || karsilastir(a.ad, b.ad));
        const kisiler = siraliKisiler(liste);
        const matrisBaslik = ["Kişi", "Departman", ...sistemler.map((s) => s.ad)];
        const matris = kisiler.map((k) => [kisiHucre(k), grupDegeri(k, "departman") || "-",
            ...sistemler.map((s) => (s.kisiler.has(k.id) ? { t: "X", h: "X", s: "admin-sayi admin-dolu" } : { t: "", h: "", s: "admin-sayi" }))]);
        const toplam = [{ t: "Kişi sayısı", h: "<strong>Kişi sayısı</strong>" }, "", ...sistemler.map((s) => ({ t: String(s.kisiler.size), h: `<strong>${s.kisiler.size}</strong>`, s: "admin-sayi" }))];
        const gorevler = gorevSatirlari(liste);
        const excel = new Map();
        const aktarim = [];
        gorevler.forEach((s) => {
            const n = metinNormal(s.metin);
            const izler = [...new Set(SISTEM_IZI.filter(([iz]) => n.includes(` ${iz}`)).map(([, ad]) => ad))];
            if (izler.includes("Excel")) {
                const x = excel.get(s.kisi.id) || { k: s.kisi, aylik: 0, adet: 0 };
                x.aylik += s.aylik || 0;
                x.adet++;
                excel.set(s.kisi.id, x);
            }
            if (izler.length >= 2 || (izler.length && iceriyor(n, ["aktar", "isle", "girilme", "giris"]).length)) aktarim.push({ s, izler });
        });
        return {
            html: `${altBaslik("Kim hangi sistemi kullanıyor", "2.6 cevapları ve görev detayları; aynı sistemin farklı yazımları birleştirilir")}
                ${tabloHtml(matrisBaslik, [...matris, toplam], "Sistem cevabı yok.")}
                ${altBaslik("Excel bağımlılığı", "görev metninde Excel geçen işler")}
                ${tabloHtml(["Kişi", "Görev", "Aylık süre (dk)"], [...excel.values()].sort((a, b) => b.aylik - a.aylik).map((x) =>
                    [kisiHucre(x.k), { t: String(x.adet), h: String(x.adet), s: "admin-sayi" }, sayiHucre(x.aylik)]), "Görevlerde Excel geçmiyor.")}
                ${altBaslik("Elle aktarım adayları", "bir sistemden diğerine ya da sisteme elle veri işlenen görevler")}
                ${tabloHtml(["Görev", "Kişi", "Sistemler", "Aylık süre (dk)"], aktarim.sort((a, b) => (b.s.aylik ?? 0) - (a.s.aylik ?? 0)).map(({ s, izler }) =>
                    [s.metin, kisiHucre(s.kisi), izler.join(", "), sayiHucre(s.aylik)]), "Aday bulunamadı.")}`,
            csv: csvVerisi(matrisBaslik, [...matris, toplam])
        };
    }

    // ---- 13) görev tanımı taslağı ----
    function tanimSecenekleri(liste) {
        const unvanlar = new Map();
        const kademeler = new Map();
        liste.forEach((k) => {
            const u = grupDegeri(k, "unvan_pozisyon") || "(ünvan yok)";
            if (!unvanlar.has(u)) unvanlar.set(u, []);
            unvanlar.get(u).push(k);
            const d = kademe(k);
            if (!kademeler.has(d)) kademeler.set(d, []);
            kademeler.get(d).push(k);
        });
        return [
            ...[...unvanlar.entries()].sort((a, b) => karsilastir(a[0], b[0])).map(([u, ks]) => ({ id: `u:${u}`, ad: `Ünvan: ${u} (${ks.length} kişi)`, kisiler: ks, baslik: u })),
            ...KADEME_SIRASI.filter((d) => kademeler.has(d)).map((d) => ({ id: `d:${d}`, ad: `Kademe: ${d} (${kademeler.get(d).length} kişi)`, kisiler: kademeler.get(d), baslik: `${d} (kademe)` })),
            ...siraliKisiler(liste).map((k) => ({ id: `k:${k.id}`, ad: `Kişi: ${k.ad}`, kisiler: [k], baslik: alanDegeri(k, "unvan_pozisyon") || k.ad }))
        ];
    }

    function enSik(degerler) {
        const sayac = new Map();
        degerler.map((d) => String(d ?? "").trim()).filter((d) => d && !anlamsizMi(d)).forEach((d) => sayac.set(d, (sayac.get(d) || 0) + 1));
        return [...sayac.entries()].sort((a, b) => b[1] - a[1]).map(([d]) => d);
    }

    // Standart İş Tanımı (F-04) taslağı: role yazılır, kişiye değil (İş Analizi Uygulayıcı El Kitabı, Bölüm 5).
    // Kişi adı içermez; metinlerde geçen kayıtlı adlar maskelenir.
    const AMAC_AZAMI_KELIME = 30;
    function amacKontrolu(metin) {
        const m = String(metin ?? "").trim();
        if (!m) return { tamam: false, not: "amaç cümlesi yok" };
        const kelime = m.split(/\s+/).filter(Boolean).length;
        const cumle = m.split(/[.!?]+\s/).filter((x) => x.trim()).length;
        const sorun = [kelime > AMAC_AZAMI_KELIME ? `${kelime} kelime (en çok ${AMAC_AZAMI_KELIME})` : "", cumle > 1 ? `${cumle} cümle (tek cümle olmalı)` : "",
            /m[ae]k\.?$/i.test(m) ? "" : "eylemle bitmiyor ([fiil] + [ne / kim için] + [hangi sonuç için])"].filter(Boolean);
        return { tamam: !sorun.length, not: sorun.join("; ") };
    }
    // Paylar toplamı tam 100 olacak şekilde yuvarlanır (en büyük kalan yöntemi)
    function yuzdeDagit(degerler) {
        const toplam = degerler.reduce((a, b) => a + b, 0);
        if (!toplam) return degerler.map(() => null);
        const ham = degerler.map((d) => (d / toplam) * 100);
        const taban = ham.map(Math.floor);
        let kalan = 100 - taban.reduce((a, b) => a + b, 0);
        ham.map((h, i) => [h - taban.at(i), i]).sort((a, b) => b[0] - a[0]).forEach(([, i]) => { if (kalan > 0) { taban.splice(i, 1, taban.at(i) + 1); kalan--; } });
        return taban;
    }

    function gorevTanimiHtml(secim) {
        const ks = secim.kisiler;
        const tek = ks.length === 1;
        const gizle = (m) => rolMetni(String(m ?? ""));
        const metinler = (alan) => enSik(ks.map((k) => k.cevaplar[alan])).map(gizle);
        const liste_ = (dizi) => (dizi.length ? `<ul>${dizi.map((d) => `<li>${esc(d)}</li>`).join("")}</ul>` : `<p class="admin-not">-</p>`);
        const paragraf = (dizi) => (dizi.length ? dizi.map((d) => `<p>${esc(d)}</p>`).join("") : `<p class="admin-not">-</p>`);
        const bekleniyor = (ne) => `<p class="admin-not">Kanıt bekleniyor: ${esc(ne)}</p>`;

        // Görevler: en çok 12 satır, zaman payları toplamı %100 (toplu aylık süreye göre)
        const gruplar = gorevGruplari(gorevSatirlari(ks), true).sort((a, b) => b.aylik - a.aylik || (b.ortYuzde ?? -1) - (a.ortYuzde ?? -1));
        const gosterilen = gruplar.length > 12 ? gruplar.slice(0, 11) : gruplar;
        const diger = gruplar.length > 12 ? gruplar.slice(11) : [];
        const paylar = yuzdeDagit([...gosterilen.map((g) => g.aylik), ...(diger.length ? [diger.reduce((t, g) => t + g.aylik, 0)] : [])]);
        const gorevSatir = [
            ...gosterilen.map((g, i) => `<tr><td>${esc(gizle(g.metin))}</td><td class="admin-sayi">${paylar.at(i) == null ? "-" : `%${paylar.at(i)}`}</td>
                <td>${g.surekli >= g.araSira ? "Sürekli" : "Ara sıra"}</td>${tek ? "" : `<td class="admin-sayi">${g.kisiler.length}/${ks.length}</td>`}</tr>`),
            ...(diger.length ? [`<tr><td>Diğer görevler (${diger.length} kalem, düşük paylı)</td><td class="admin-sayi">${paylar.at(-1) == null ? "-" : `%${paylar.at(-1)}`}</td><td>-</td>${tek ? "" : "<td></td>"}</tr>`] : [])
        ].join("");

        const amaclar = metinler("rol_amaci");
        const amac = amacKontrolu(amaclar[0]);
        const ciktilar = enSik(ks.flatMap((k) => (k.cevaplar.giden_belgeler || []).map((r) => [r.belge, r.yer_amac].map((x) => String(x ?? "").trim()).filter((x) => x && !anlamsizMi(x) && !YOK_DEGER.test(x)).join(" → ")))).map(gizle).slice(0, 5);
        const yetkiSoru = SORULAR.find((s) => s.id === "yetkiler");
        const yetkiler = (yetkiSoru?.secenekler || []).map((s) => ({ s, n: ks.filter((k) => (k.cevaplar.yetkiler || []).includes(s.deger)).length })).filter((x) => x.n);
        const beyanKpi = enSik(ks.flatMap((k) => beyanGostergeleri(k.cevaplar))).map(gizle).slice(0, 6);
        const taslakKpi = beyanKpi.length >= 3 ? [] : grupGostergeleri(ks).sort((a, b) => b.destek - a.destek).slice(0, 6 - beyanKpi.length).map((g) => `${g.gosterge} (${g.boyut.toLocaleLowerCase("tr-TR")}; taslak gösterge)`);
        const kpi = [...beyanKpi, ...taslakKpi];
        const mevzuat = metinler("politika_prosedur").filter((m) => !YOK_DEGER.test(m)).slice(0, 6);
        const kontaklar = (alan) => enSik(ks.flatMap((k) => (k.cevaplar[alan] || []).map((r) => [r.kisi, r.konu].map((x) => String(x ?? "").trim()).filter((x) => x && !anlamsizMi(x)).join(" – ")))).map(gizle);
        const sertifikalar = enSik(ks.flatMap((k) => (k.cevaplar.lisans_sertifikalar || []).flatMap(listeMaddeleri))).filter((s) => !YOK_DEGER.test(s));
        const sistemler = enSik(ks.flatMap((k) => (k.cevaplar.sistemler || []).flatMap(listeMaddeleri).map(sistemAdi)));
        const araclar = enSik(ks.flatMap((k) => (k.cevaplar.araclar || []).flatMap(listeMaddeleri)));
        const ort = (alan) => { const d = ks.map((k) => sayiyaCevir(k.cevaplar[alan])).filter((n) => !Number.isNaN(n)); return d.length ? Math.round(d.reduce((a, b) => a + b, 0) / d.length) : null; };
        const riskler = [["İş kazası", ks.map((k) => k.cevaplar.risk_kaza_siddet)], ["Meslek hastalığı", ks.filter((k) => isaretli(k.cevaplar.risk_meslek_var)).map((k) => k.cevaplar.risk_meslek_siddet)],
            ["Trafik kazası", ks.filter((k) => isaretli(k.cevaplar.risk_trafik_var)).map((k) => k.cevaplar.risk_trafik_siddet)]]
            .map(([ad, d]) => [ad, enSik(d.filter((x) => RISK_SEVIYE.includes(x)))[0]]).filter(([, s]) => s);
        const bagli = enSik(ks.flatMap((k) => (k.cevaplar.personel_unvanlar || []).map((r) => [r.unvan, r.sayi].map((x) => String(x ?? "").trim()).filter(Boolean).join(": ")))).map(gizle);
        // Nitelikler: yapılandırılmış profil (yetkinliklerde temel olanların hepsi, tercihlerden en sık 4'ü)
        const profil = iseAlimProfili(ks);
        let tercihYetkinlik = 0;
        const kriterler = profil.satirlar.filter((s) => {
            if (["Eğitim", "Deneyim", "Belge", "Uyum"].includes(s.grup)) return s.durum !== "Veri yok" || s.kriter === "Asgari eğitim düzeyi";
            if (s.kriter === "Yetkinlik") return s.durum === "Temel" || (tercihYetkinlik++ < 4 && !tek);
            return s.kriter === "Sistem / program" && s.durum !== "Tercih";
        });
        const kosul = (kriter) => profil.satirlar.filter((s) => s.grup === "Çalışma koşulları" && s.kriter === kriter);
        const destek = (s) => (tek ? "" : ` <span class="admin-not">(${s.destek}/${profil.n})</span>`);

        // İş tanımı kalite kontrol listesi (El Kitabı 5.1); otomatik olarak değerlendirilebilenler işaretlenir
        const isaret = (tamam) => (tamam === true ? "✓" : tamam === false ? "✗" : "—");
        const kontroller = [
            ["Amaç tek cümle, eylemle kurulmuş, en çok 30 kelime", amac.tamam, amac.not],
            ["Görev sayısı ≤ 12 ve zaman payları toplamı %100", gruplar.length > 0 && paylar.some((p) => p != null), gruplar.length ? "" : "görev yok"],
            ["Temel çıktılar (3–5 madde)", ciktilar.length >= 3, ciktilar.length < 3 ? `${ciktilar.length} çıktı` : ""],
            ["Her yetki için sınır ve onay makamı yazılı", false, "görüşmede sorulmadı; birinci yöneticiyle tamamlanmalı"],
            ["KPI'lar (3–6) hedef kartıyla tutarlı", kpi.length >= 3 ? null : false, kpi.length >= 3 ? "hedef kartıyla karşılaştırılmalı" : `${kpi.length} gösterge`],
            ["Nitelikler rolün gereği; kişinin ek niteliği yok", null, "görüşmeden çıkarıldı; birim yöneticisi onaylamalı"],
            ["Çalışma koşulları F-05 ve gözlemle tutarlı", null, "saha gözlemiyle doğrulanmalı"],
            ["Mevzuat / denetim temas noktaları yazılı ya da 'yok'", mevzuat.length > 0 || null, mevzuat.length ? "" : "belirtilmedi; 'yok' ise öyle yazılmalı"],
            ["Kişi adı, ücret, performans bilgisi yok", true, "kayıtlı adlar maskelendi"],
            ["Birinci yönetici imzası", null, "imza bölümünde"]
        ];

        return `<article class="admin-tanim" id="tanimBelge">
            <h2>Görev Tanımı: ${esc(secim.baslik)}</h2>
            <p class="admin-not">Standart iş tanımı (F-04) taslağı · ${tek ? "1 görüşmeden" : `${ks.length} görüşmeden birleştirildi`} · role yazılır, kişiye değil; kişi adı içermez · birinci yönetici onayına kadar taslaktır</p>
            <table class="admin-tanim-kunye"><tbody>
                <tr><th>Standart unvan</th><td>${esc(secim.baslik)}</td></tr>
                <tr><th>Kademe</th><td>${esc(enSik(ks.map(kademe))[0] || "-")}</td></tr>
                <tr><th>Birim (departman / bölüm)</th><td>${esc([...new Set([enSik(ks.map((k) => grupDegeri(k, "departman")))[0], enSik(ks.map((k) => grupDegeri(k, "bolum")))[0]].filter(Boolean))].join(" / ") || "-")}</td></tr>
                <tr><th>Raporlama hattı</th><td>${esc(gizle(metinler("ust_amir_pozisyonu")[0] || "-"))}</td></tr>
                <tr><th>Ayrıca raporladığı</th><td>${esc(enSik(ks.flatMap((k) => (k.cevaplar.diger_iletisim || []).map((r) => r.pozisyon))).map(gizle).join(", ") || "-")}</td></tr>
                <tr><th>Yönettiği personel</th><td>${esc(bagli.join(", ") || "-")}</td></tr>
                <tr><th>Görüşülen kadro</th><td>${ks.length} kişi</td></tr>
                <tr><th>İş ailesi / kariyer hattı</th><td class="admin-not">Analist önerisi bekleniyor</td></tr>
            </tbody></table>
            <h3>1. İşin amacı</h3>
            ${amaclar.length ? `<p>${esc(amaclar[0])}</p>${amaclar.length > 1 ? `<p class="admin-not">Diğer ifadeler: ${esc(amaclar.slice(1, 4).join(" · "))}</p>` : ""}` : bekleniyor("amaç cümlesi")}
            ${amaclar.length && !amac.tamam ? `<p class="admin-not">Düzenlenmeli: ${esc(amac.not)}. Biçim: [fiil] + [ne / kim için] + [hangi sonuç için], tek cümle.</p>` : ""}
            <h3>2. Temel çıktılar</h3>
            ${ciktilar.length ? liste_(ciktilar) : bekleniyor("ölçülebilir ürün / hizmet / rapor (3–5 madde)")}
            <h3>3. Görevler</h3>
            ${gruplar.length ? `<table class="admin-tanim-tablo"><thead><tr><th>Görev</th><th>Zaman payı</th><th>Süreklilik</th>${tek ? "" : "<th>Yapan</th>"}</tr></thead><tbody>${gorevSatir}</tbody></table>
                <p class="admin-not">Zaman payı, görev sürelerinin toplam içindeki payıdır (toplam %100). Görev metinleri [eylem] + [nesne] + [amaç / ölçüt] biçiminde gözden geçirilmelidir.</p>
                ${diger.length && (paylar.at(-1) ?? 0) > 25 ? `<p class="admin-not"><strong>Birleştirilmeli:</strong> ${gruplar.length} farklı görev ifadesi var ve ilk 11 görev zamanın yalnızca %${100 - paylar.at(-1)}'ini kapsıyor.
                    Aynı işi anlatan görevler analistçe birleştirilerek en çok 12 göreve indirilmelidir.</p>` : ""}` : bekleniyor("görev listesi")}
            <h3>4. Yetki ve onay sınırları</h3>
            ${yetkiler.length ? `<ul>${yetkiler.map(({ s, n }) => `<li>${esc(s.etiket)}${tek ? "" : ` <span class="admin-not">(${n}/${ks.length})</span>`}</li>`).join("")}</ul>` : ""}
            ${paragraf(metinler("mevcut_yetkiler"))}
            <p class="admin-not">Her yetki için sayısal sınır (TL / adet) ve onay makamı birinci yöneticiyle yazılmalıdır.</p>
            <h3>5. Başarı ölçütleri (KPI)</h3>
            ${kpi.length ? liste_(kpi) : bekleniyor("3–6 gösterge")}
            <p class="admin-not">Hedef kartı / birim karnesiyle karşılaştırılmalı; "taslak gösterge" olanlar Performans sekmesinden önerilmiştir.</p>
            <h3>6. İç ve dış arayüzler</h3>
            <p><strong>Kurum içi:</strong></p>${liste_(kontaklar("ic_kontaklar").slice(0, 10))}
            <p><strong>Kurum dışı:</strong></p>${liste_(kontaklar("dis_kontaklar").slice(0, 10))}
            <h3>7. Gerekli nitelikler</h3>
            <p class="admin-not">Rolün gerektirdiği asgari nitelikler; kişinin ek niteliği yazılmaz. Görüşmelerden çıkarılmış öneridir, birim yöneticisinin onayıyla kesinleşir.
                ${profil.eksik.length ? `Veri eksik: ${esc(profil.eksik.join(", "))}.` : ""} ${profil.celiski.length ? `Görüşler farklı: ${esc(profil.celiski.join(", "))}.` : ""}</p>
            <table class="admin-tanim-tablo"><thead><tr><th>Kriter</th><th>Öneri</th><th>Durum</th>${tek ? "" : "<th>Destek</th>"}</tr></thead><tbody>
                ${kriterler.map((s) => `<tr><td>${esc(s.kriter === "Yetkinlik" ? s.grup : s.kriter)}</td><td>${esc(s.oneri)}</td><td>${esc(tek && s.durum === "Zorunlu (öneri)" ? "Belirtildi" : s.durum)}</td>${tek ? "" : `<td class="admin-sayi">${s.destek}/${profil.n}</td>`}</tr>`).join("")}
            </tbody></table>
            <p><strong>Kullanılan sistem ve araçlar:</strong> ${esc([...sistemler, ...araclar].join(", ") || "-")}</p>
            <p class="admin-not"><strong>Görüşmedeki ifadeler.</strong>
                Eğitim: ${esc(metinler("egitim").join(" · ") || "-")} —
                Belgeler: ${esc(sertifikalar.join(", ") || "-")} —
                Deneyim: ${esc(metinler("yeni_deneyim").join(" · ") || "-")} —
                Beceriler: ${esc(metinler("diger_bilgi_beceri").join(" · ") || "-")} —
                İş başı: ${esc(metinler("yetkinlik_suresi").join(" · ") || "-")}</p>
            <h3>8. Çalışma koşulları</h3>
            <p><strong>Çalışma yeri:</strong> masa başı %${ort("yuzde_masa") ?? "-"}, bölümler arası %${ort("yuzde_bolumler") ?? "-"}, ofis dışı %${ort("yuzde_mobil") ?? "-"}</p>
            <p><strong>Çaba:</strong> zihinsel %${ort("caba_zihinsel_yuzde") ?? "-"}, fiziksel %${ort("caba_fiziksel_yuzde") ?? "-"}</p>
            <p><strong>Riskler:</strong> ${esc(riskler.map(([a, s]) => `${a} (${s})`).join(", ") || "-")}</p>
            <p><strong>Ortam koşulları:</strong> ${kosul("Ortam koşulu").map((s) => `${esc(s.oneri)}${destek(s)}`).join(", ")
                || esc("-")}${kosul("Uzun süre ayakta çalışma").length ? `; uzun süre ayakta çalışma${destek(kosul("Uzun süre ayakta çalışma")[0])}` : ""}</p>
            <p><strong>Çalışma düzeni:</strong> ${[...kosul("Haftalık çalışma").map((s) => `haftada ${esc(s.oneri)}`), ...kosul("Fazla mesai").map((s) => `fazla mesai olabilir${destek(s)}`),
                ...kosul("Nöbet").map((s) => `nöbet olabilir${destek(s)}`)].join("; ") || "-"}</p>
            <h3>9. Mevzuat ve denetim temas noktaları</h3>
            ${mevzuat.length ? liste_(mevzuat) : `<p class="admin-not">Belirtilmedi. Rolün sahibi olduğu bir uyum sorumluluğu (SUBİS, HACCP, İSG vb.) yoksa "yok" yazılır.</p>`}
            <h3>Kontrol listesi</h3>
            <table class="admin-tanim-tablo"><thead><tr><th></th><th>İş tanımı kontrolü (El Kitabı 5.1)</th><th>Not</th></tr></thead><tbody>
                ${kontroller.map(([ad, tamam, not]) => `<tr><td>${isaret(tamam)}</td><td>${esc(ad)}</td><td class="admin-not">${esc(not || "")}</td></tr>`).join("")}
            </tbody></table>
            <table class="admin-tanim-kunye"><tbody>
                <tr><th>Hazırlayan (analist)</th><td>&nbsp;</td><th>Tarih / imza</th><td>&nbsp;</td></tr>
                <tr><th>Birinci yönetici</th><td>&nbsp;</td><th>Tarih / imza</th><td>&nbsp;</td></tr>
            </tbody></table>
        </article>`;
    }

    function tanimAnalizi(liste) {
        const secenekler = tanimSecenekleri(liste);
        const secim = secenekler.find((s) => s.id === durum.tanimSecim) || secenekler[0];
        durum.tanimSecim = secim.id;
        return {
            html: `<div class="admin-tanim-arac">
                    <select class="input" data-tanim-sec aria-label="Görev tanımı için kişi ya da ünvan seçin">${secenekler.map((s) => `<option value="${esc(s.id)}" ${s.id === secim.id ? "selected" : ""}>${esc(s.ad)}</option>`).join("")}</select>
                    <button type="button" class="button secondary small" data-tanim-word>Word indir</button>
                    <button type="button" class="button ghost small" data-tanim-yazdir>Yazdır / PDF</button>
                    <button type="button" class="button ghost small" data-tanim-toplu="u" title="Filtrelenen kişilerin tüm ünvanları tek Word dosyasında, her biri ayrı sayfada">Tüm ünvanlar (Word)</button>
                    <button type="button" class="button ghost small" data-tanim-toplu="d" title="Her kademe için birleştirilmiş görev tanımı, tek Word dosyasında">Tüm kademeler (Word)</button>
                </div>
                ${gorevTanimiHtml(secim)}`,
            csv: null
        };
    }

    function tanimDosyaAdi() {
        const ad = kucuk(document.querySelector("#tanimBelge h2")?.textContent.replace("Görev Tanımı:", "") || "gorev-tanimi");
        return `gorev-tanimi-${siklikNormal(ad).replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "") || "taslak"}`;
    }

    const TANIM_WORD_STIL = "body{font-family:Calibri,Arial,sans-serif;font-size:11pt}h1{font-size:18pt}h2{font-size:16pt}h3{font-size:12pt;margin-top:14pt;color:#1d4ed8}table{border-collapse:collapse;width:100%}th,td{border:1px solid #999;padding:4pt;vertical-align:top;text-align:left}.admin-not{color:#666;font-size:9pt}";

    function wordBelgesiIndir(govde, dosyaAdi, baslik) {
        const html = `<html xmlns:o="urn:schemas-microsoft-com:office:office" xmlns:w="urn:schemas-microsoft-com:office:word"><head><meta charset="utf-8"><title>${esc(baslik)}</title><style>${TANIM_WORD_STIL}</style></head><body>${govde}</body></html>`;
        saveAs(new Blob(["\ufeff", html], { type: "application/msword" }), dosyaAdi);
    }

    function tanimWordIndir() {
        const belge = document.getElementById("tanimBelge");
        if (!belge) return;
        wordBelgesiIndir(belge.innerHTML, `${tanimDosyaAdi()}.doc`, "Görev Tanımı");
    }

    // Tüm ünvanlar ya da kademeler: içindekiler + her tanım ayrı sayfada
    function tanimTopluWordIndir(tur) {
        const secenekler = tanimSecenekleri(filtreliKayitlar()).filter((s) => s.id.startsWith(`${tur}:`));
        if (!secenekler.length) return;
        const sayfaSonu = `<br clear="all" style="page-break-before:always">`;
        const kapak = `<h1>Görev Tanımları (${tur === "u" ? "ünvan" : "kademe"} bazında)</h1>
            <p class="admin-not">${bugun()} · ${secenekler.length} ${tur === "u" ? "ünvan" : "kademe"} · görüşmelerden üretilmiş taslaktır, birim yöneticileriyle gözden geçirilmelidir.</p>
            <ol>${secenekler.map((s) => `<li>${esc(s.baslik)} (${s.kisiler.length} görüşme)</li>`).join("")}</ol>`;
        const govde = [kapak, ...secenekler.map((s) => gorevTanimiHtml(s).replace(' id="tanimBelge"', ""))].join(sayfaSonu);
        wordBelgesiIndir(govde, `gorev-tanimlari-${tur === "u" ? "unvan" : "kademe"}-${secenekler.length}-${bugun()}.doc`, "Görev Tanımları");
        mesajGoster(`${secenekler.length} ${tur === "u" ? "ünvanın" : "kademenin"} görev tanımı tek Word dosyasına indirildi (filtreler uygulandı).`);
    }

    function tanimYazdir() {
        const belge = document.getElementById("tanimBelge");
        if (!belge) return;
        const pencere = window.open("", "_blank");
        if (!pencere) { alert("Yazdırma penceresi açılamadı (açılır pencere engeli)."); return; }
        pencere.document.write(`<!doctype html><html lang="tr"><head><meta charset="utf-8"><title>${esc(tanimDosyaAdi())}</title>
            <style>body{font-family:Arial,sans-serif;font-size:11pt;margin:24px}h3{color:#1d4ed8}table{border-collapse:collapse;width:100%}th,td{border:1px solid #999;padding:4px 6px;vertical-align:top;text-align:left}.admin-not{color:#666;font-size:9pt}</style>
            </head><body>${belge.innerHTML}</body></html>`);
        pencere.document.close();
        pencere.focus();
        pencere.print();
    }

    // ---- 14) yetkinlik ve eğitim ihtiyacı ----
    function yetkinlikAnalizi(liste) {
        const satirlar = siraliKisiler(liste).map((k) => {
            const c = k.cevaplar;
            const yil = sayiyaCevir(c.calisma_yil), ay = sayiyaCevir(c.calisma_ay);
            const mevcut = (Number.isNaN(yil) ? 0 : yil * 12) + (Number.isNaN(ay) ? 0 : ay);
            const bilinmiyor = Number.isNaN(yil) && Number.isNaN(ay);
            const gerekli = sureAy(c.yeni_deneyim);
            const isbasi = sureAy(c.yetkinlik_suresi, true);
            const bulgu = [];
            if (!bilinmiyor && isbasi != null && mevcut < isbasi) bulgu.push(["İş başı eğitim süresi içinde", "kirmizi"]);
            else if (!bilinmiyor && gerekli != null && mevcut < gerekli) bulgu.push(["Pozisyonda, istenen deneyim süresinin altında", ""]);
            if (bosMu(c.egitim) || anlamsizMi(c.egitim)) bulgu.push(["Eğitim şartı yazılmamış", ""]);
            return { k, mevcut: bilinmiyor ? null : mevcut, gerekli, isbasi, bulgu };
        });
        const basliklar = ["Kişi", "Ünvan", "Pozisyondaki süre", "İstenen deneyim", "İş başı eğitimi", "Bulgu"];
        const tablo = satirlar.map((s) => [kisiHucre(s.k), alanDegeri(s.k, "unvan_pozisyon") || "-", ayMetni(s.mevcut), ayMetni(s.gerekli), ayMetni(s.isbasi),
            { t: s.bulgu.map((b) => b[0]).join(", "), h: s.bulgu.map(([m, t]) => etiketHucre(m, t).h).join(" ") || "-" }]);
        const say = (dizi) => {
            const m = new Map();
            dizi.forEach(({ k, d }) => { const anahtar = kucuk(d); const x = m.get(anahtar) || { d, kisiler: new Set() }; x.kisiler.add(k.id); m.set(anahtar, x); });
            return [...m.values()].sort((a, b) => b.kisiler.size - a.kisiler.size);
        };
        const sertifikalar = say(liste.flatMap((k) => (k.cevaplar.lisans_sertifikalar || []).flatMap(listeMaddeleri).filter((d) => !YOK_DEGER.test(d) && !anlamsizMi(d)).map((d) => ({ k, d }))));
        const beceriler = say(liste.flatMap((k) => listeMaddeleri(String(k.cevaplar.diger_bilgi_beceri ?? "").replace(/\n/g, ",")).filter((d) => d.length > 2 && !anlamsizMi(d)).map((d) => ({ k, d }))));
        const egitimDuzeyi = (m) => {
            const n = siklikNormal(m);
            if (/yuksek lisans|master/.test(n)) return "Yüksek lisans";
            if (/on ?lisans|meslek yuksek/.test(n)) return "Ön lisans";
            if (/lisans|universite|muhendis/.test(n)) return "Lisans";
            if (/lise/.test(n)) return "Lise";
            return null;
        };
        const duzey = say(liste.map((k) => ({ k, d: egitimDuzeyi(k.cevaplar.egitim) })).filter((x) => x.d));
        const ozet = (dizi, ad) => tabloHtml([ad, "Kişi"], dizi.slice(0, 15).map((x) => [x.d, { t: String(x.kisiler.size), h: String(x.kisiler.size), s: "admin-sayi" }]), "Cevap yok.");
        return {
            html: `<p class="admin-not">Pozisyondaki süre (1. bölüm) ile istenen deneyim (6.1) ve iş başı eğitimi (6.2) karşılaştırılır. Kişinin önceki deneyimi formda sorulmadığından "altında" bulgusu eğitim ihtiyacı adayıdır, kesin değildir.</p>
                ${tabloHtml(basliklar, tablo)}
                <div class="admin-iki-sutun">
                    <div>${altBaslik("İstenen eğitim düzeyi", "4.1")}${ozet(duzey, "Düzey")}</div>
                    <div>${altBaslik("İstenen lisans / sertifikalar", "4.2")}${ozet(sertifikalar, "Lisans / sertifika")}</div>
                </div>
                ${altBaslik("İstenen bilgi ve beceriler", "4.3; eğitim planlaması için en sık geçenler")}${ozet(beceriler, "Bilgi / beceri")}`,
            csv: csvVerisi(basliklar, tablo)
        };
    }

    // =====================================================================
    // İşe alım kriterleri: serbest metin cevaplar standart kalemlere çevrilir,
    // ünvan ya da kademe bazında kaç kişinin hangi kriteri istediği sayılır.
    // =====================================================================

    // Kademe ünvandan çıkarılır (parantez içi yok sayılır); sıra önemlidir:
    // "Üretim vardiya sorumlusu Boylama mühendisi" -> Mühendis, "Aşçı" ve "Aşçı Yardımcısı" -> Personel
    const KADEMELER = [
        ["Müdür", ["mudur"]], ["Şef", ["sef"]], ["Amir", ["amir"]], ["Mühendis", ["muhendis"]],
        ["Sorumlu / Uzman", ["sorumlu", "uzman"]], ["Formen", ["formen"]],
        ["Personel", ["yardimci", "personel", "isci", "operator", "eleman", "asci"]], ["Usta", ["usta"]],
        ["Teknik", ["teknik", "teknisyen", "bakim"]]
    ];
    const KADEME_SIRASI = [...KADEMELER.map(([ad]) => ad), "Diğer"];

    function kademe(k) {
        const n = metinNormal(String(alanDegeri(k, "unvan_pozisyon")).replace(/\([^)]*\)/g, " "));
        const bulunan = KADEMELER.find(([, kokler]) => iceriyor(n, kokler).length);
        return bulunan ? bulunan[0] : "Diğer";
    }

    const EGITIM_DUZEYLERI = ["Şart yok", "Okuryazar", "İlkokul", "Ortaokul", "Lise", "Ön lisans", "Lisans", "Yüksek lisans"];

    // Metinde geçen eğitim düzeyleri (sıra numarası); "Önlisans ve Lisans" -> [5, 6]
    function egitimDuzeyleri(metin) {
        let n = metinNormal(metin);
        const bul = new Set();
        if (/ yuksek lisans| master/.test(n)) { bul.add(7); n = n.replace(/ yuksek lisans/g, " "); }
        if (/ on ?lisans| meslek yuksek| myo | teknikeri? /.test(n)) { bul.add(5); n = n.replace(/ on ?lisans/g, " "); }
        if (/ lisans| universite| fakulte| muhendis/.test(n)) bul.add(6);
        if (/ lise/.test(n)) bul.add(4);
        if (/ orta ?okul| ilkogretim/.test(n)) bul.add(3);
        if (/ ilk ?okul/.test(n)) bul.add(2);
        if (/ okur ?yazar/.test(n)) bul.add(1);
        if (!bul.size && / (yok|gerek yok|gerekmez|gerekli degil|gerekliligi yok|sart degil|onemli degil|aranmaz)/.test(n)) bul.add(0);
        return [...bul];
    }

    const EGITIM_ALANLARI = [
        ["Su ürünleri", ["su urun"]], ["Gıda", ["gida"]], ["Kimya / Biyoloji", ["kimya", "biyolo"]], ["Ziraat / Tarım", ["ziraat", "tarim"]],
        ["Makine / Elektrik", ["makine", "makina", "elektri", "mekatron"]], ["Endüstri", ["endustri"]], ["İşletme / İktisat", ["isletme", "iktisat"]],
        ["İK / Çalışma ekonomisi", ["insan kaynak", "ceko", "calisma ekonomi"]], ["Muhasebe / Maliye", ["muhasebe", "maliye"]],
        ["Aşçılık / Gastronomi", ["ascilik", "gastronomi", "mutfak"]], ["Bilgisayar / Bilişim", ["bilgisayar", "bilisim"]]
    ];

    const SERTIFIKALAR = [
        ["Hijyen belgesi", ["hijyen"]], ["HACCP", ["haccp"]], ["BRC", ["brc"]], ["IFS", ["ifs"]], ["ISO 9001", ["iso 9001"]],
        ["Gıda güvenliği (ISO 22000 vb.)", ["iso 22000", "fssc", "gida guvenl"]], ["Helal", ["helal", "halal"]],
        ["İSG eğitimi", ["isg", "is sagligi", "is guvenligi"]], ["İlk yardım", ["ilk yardim", "ilkyardim"]],
        ["Forklift / iş makinesi", ["forklift", "is makine", "operator"]], ["Sürücü belgesi", ["ehliyet", "surucu belge"]],
        ["Ustalık / MYK belgesi", ["ustalik", "usta ogretici", "myk", "mesleki yeterlil"]], ["GlobalG.A.P.", ["global gap", "globalgap"]],
        ["ASC / MSC", ["asc ", "msc ", "ascmsc"]], ["Bilgisayar / Office sertifikası", ["office", "bilgisayar", "excel"]]
    ];

    // Yetkinlik sözlüğü: görüşmedeki farklı ifadeler standart yetkinliğe bağlanır (kelime başı eşleşir)
    const YETKINLIKLER = [
        { ad: "İletişim", tur: "Davranışsal", kokler: ["iletisim", "ikna", "insan iliski", "diksiyon", "kendini ifade", "muzakere", "guler yuz", "saygi", "yaklasim"] },
        { ad: "Ekip yönetimi / liderlik", tur: "Davranışsal", kokler: ["ekip yonet", "liderlik", "lider", "personel yonet", "insan yonet", "yonetici", "yonlendir", "yonetme", "motive", "vardiya yonet"] },
        { ad: "Takım çalışması", tur: "Davranışsal", kokler: ["takim calis", "ekip calis", "ekip ruh", "uyumlu", "uyum", "takim ruh"] },
        { ad: "Zaman yönetimi / hız", tur: "Davranışsal", kokler: ["zaman yonet", "hizli", "cabuk", "seri ", "pratik ol"] },
        { ad: "Planlama ve organizasyon", tur: "Davranışsal", kokler: ["planla", "organiz", "koordin", "programla"] },
        { ad: "Analitik düşünme / problem çözme", tur: "Davranışsal", kokler: ["analitik", "problem coz", "cozum odak", "pratik zeka", "karar ver", "mantik", "zeki", "zeka", "hafiza"] },
        { ad: "Öğrenmeye açıklık", tur: "Davranışsal", kokler: ["gelisime acik", "ogrenme", "sorgula", "yenilige acik", "kendini gelistir"] },
        { ad: "Stres ve kriz yönetimi", tur: "Davranışsal", kokler: ["kriz", "stres", "baski alt", "sakin"] },
        { ad: "Dikkat ve titizlik", tur: "Davranışsal", kokler: ["dikkat", "titiz", "detay", "ozen", "takip", "takib", "kontrol becer", "kontrol yetene", "kontrollu", "ayrinti"] },
        { ad: "Sorumluluk ve disiplin", tur: "Davranışsal", kokler: ["sorumluluk", "disiplin", "duzenli", "guvenilir", "durust", "ahlak", "ozveri", "azim", "isini sev", "calisk"] },
        { ad: "Empati ve sabır", tur: "Davranışsal", kokler: ["empati", "sabir", "sabirl", "anlayis"] },
        { ad: "Bilgisayar / Office", tur: "Teknik", kokler: ["bilgisayar", "office", "excel", "word", "powerpoint", "erp", "program kullan", "pc ", "netsis", "mail", "e posta", "eposta", "pdks"] },
        { ad: "Gıda güvenliği ve kalite sistemleri", tur: "Teknik", kokler: ["hijyen", "haccp", "gida guvenl", "sanitasyon", "brc", "ifs", "gmp", "kalite yonetim", "kalite guvence", "kalite surec", "hammadde kalite"] },
        { ad: "Raporlama ve dokümantasyon", tur: "Teknik", kokler: ["rapor", "dokuman", "dokumantasyon", "kayit takib", "kayit tut", "evrak"] },
        { ad: "İK / bordro / muhasebe bilgisi", tur: "Teknik", kokler: ["muhasebe", "bordro", "tahakkuk", "puantaj", "ise alim", "oryantasyon", "is kazasi", "ozluk", "sgk"] },
        { ad: "Ürün / balık bilgisi", tur: "Teknik", kokler: ["balik", "balig", "urun bilgi", "tur bilgi", "kalibre", "fileto", "kesim", "su urun"] },
        { ad: "Kalite kontrol ve ölçüm", tur: "Teknik", kokler: ["kalite kontrol", "etiket kontrol", "olcum", "olcu", "gramaj", "numune", "termometre", "sicaklik"] },
        { ad: "Makine / ekipman kullanımı", tur: "Teknik", kokler: ["makine", "makina", "ekipman", "forklift", "transpalet", "handlift", "cihaz", "el aleti", "el aletler", "elektrik"] },
        { ad: "Hesap / sayısal beceri", tur: "Teknik", kokler: ["hesap", "matematik", "sayisal", "rakam"] },
        { ad: "Mevzuat ve prosedür bilgisi", tur: "Teknik", kokler: ["mevzuat", "kanun", "is hukuk", "prosedur", "standart", "yonetmelik"] },
        { ad: "El becerisi", tur: "Teknik", kokler: ["el beceri", "el yatkin", "el pratik", "el kabiliyet", "bicak"] },
        { ad: "Fiziksel dayanıklılık", tur: "Teknik", kokler: ["dayanikli", "dayanakli", "soguga", "guclu olmal", "kuvvet", "ayakta", "fiziksel", "saglikli"] },
        { ad: "Eğitim verme / öğretme", tur: "Teknik", kokler: ["egitim ver", "ogret", "egitmen", "yetistir"] }
    ];

    const varMi = (metin) => !bosMu(metin) && !anlamsizMi(metin) && !YOK_DEGER.test(String(metin).trim());

    // Bir kişinin işe alıma ilişkin cevaplarının standart hali (sonuç önbelleğe alınır)
    const kriterOnbellek = new WeakMap();
    function kisiKriterleri(k) {
        if (kriterOnbellek.has(k)) return kriterOnbellek.get(k);
        const c = k.cevaplar;
        const duzeyler = egitimDuzeyleri(c.egitim);
        const egitimN = metinNormal(c.egitim);
        const denN = metinNormal(c.yeni_deneyim);
        const sartDegil = / (olmasa da olur|deneyim gerek(mez| yok)|deneyimsiz|sart degil|aranmaz|gerekmez)/.test(denN);
        const sertMaddeler = (c.lisans_sertifikalar || []).flatMap(listeMaddeleri).filter((m) => m && !anlamsizMi(m));
        const sertifikalar = new Set();
        const digerSertifika = [];
        sertMaddeler.filter((m) => !YOK_DEGER.test(m)).forEach((m) => {
            const n = metinNormal(m);
            const es = SERTIFIKALAR.filter(([, kok]) => iceriyor(n, kok).length).map(([ad]) => ad);
            if (es.length) es.forEach((e) => sertifikalar.add(e));
            else if (!/ (lisans|onlisans|diploma|mezun)/.test(n)) digerSertifika.push(m);
        });
        const yetN = metinNormal(`${c.diger_bilgi_beceri || ""} ${c.yeni_deneyim || ""}`);
        const fiziksel = sayiyaCevir(c.caba_fiziksel_yuzde);
        const faktorSoru = SORULAR.find((s) => s.id === "ortam_faktor");
        const faktorler = [...new Set((c.ortam_faktor || []).map((x) => String(x).split(":")[1]).filter((f) => f && f !== "diger"))]
            .map((f) => faktorSoru?.secenekler.find((o) => o.deger === f)?.etiket || f);
        const sonuc = {
            egitim: duzeyler.length ? Math.min(...duzeyler) : null,
            egitimAlan: EGITIM_ALANLARI.filter(([, kok]) => iceriyor(egitimN, kok).length).map(([ad]) => ad),
            deneyimAy: sartDegil ? 0 : sureAy(c.yeni_deneyim),
            deneyimSartDegil: sartDegil,
            sektor: [
                ...(iceriyor(denN, ["su urun", "balik"]).length ? ["Su ürünleri / balık sektörü"] : []),
                ...(iceriyor(denN, ["gida"]).length ? ["Gıda sektörü"] : []),
                ...(iceriyor(denN, ["yonet", "liderlik"]).length ? ["Yönetim / ekip yönetimi deneyimi"] : [])
            ],
            sertifikaCevap: sertMaddeler.length > 0,
            sertifikaYok: sertMaddeler.length > 0 && sertMaddeler.every((m) => YOK_DEGER.test(m)),
            sertifikalar: [...sertifikalar],
            digerSertifika,
            yetkinlikler: YETKINLIKLER.filter((y) => iceriyor(yetN, y.kokler).length).map((y) => y.ad),
            // Büyük/küçük harf farkı tek ad sayılır ("barkod makinesi" = "Barkod makinesi")
            sistemler: [...new Map((c.sistemler || []).flatMap(listeMaddeleri).map(sistemAdi).filter(Boolean)
                .map((s) => [kucuk(s), s.charAt(0).toLocaleUpperCase("tr-TR") + s.slice(1)])).values()],
            fiziksel: Number.isNaN(fiziksel) ? null : fiziksel,
            faktorler,
            ayakta: iceriyor(metinNormal(`${c.caba_fiziksel_aciklama || ""} ${c.diger_bilgi_beceri || ""}`), ["ayakta"]).length > 0,
            isbasiAy: (() => {
                const ay = sureAy(c.yetkinlik_suresi, true);
                const acik = iceriyor(metinNormal(c.yetkinlik_suresi), ["isbasi", "is basi", "egitim", "oryantasyon", "uyum"]).length > 0;
                return ay != null && (acik || ay <= 12) ? ay : null;
            })(),
            haftalikGun: String(c.haftalik_gun ?? "").trim(),
            fazlaMesai: varMi(c.fazla_mesai),
            nobet: varMi(c.nobet),
            yonetici: c.liderlik_var === "Evet"
        };
        kriterOnbellek.set(k, sonuc);
        return sonuc;
    }

    const ortanca = (dizi) => {
        const s = dizi.filter((x) => x != null && !Number.isNaN(x)).sort((a, b) => a - b);
        return s.length ? s[Math.floor((s.length - 1) / 2)] : null;
    };

    // Bir grubun (ünvan / kademe) işe alım profili: her kriter için öneri, destek (k/n) ve durum
    function iseAlimProfili(kisiler) {
        const n = kisiler.length;
        const kr = kisiler.map(kisiKriterleri);
        const durumAdi = (destek, yanit = n) => (!yanit ? "Veri yok" : destek / n >= 0.5 ? "Zorunlu (öneri)" : destek ? "Tercih" : "Veri yok");
        const sayim = (fn) => {
            const m = new Map();
            kr.forEach((x) => [...new Set(fn(x) || [])].forEach((d) => m.set(d, (m.get(d) || 0) + 1)));
            return [...m.entries()].sort((a, b) => b[1] - a[1] || karsilastir(a[0], b[0]));
        };
        const satirlar = [];
        const ekle = (grup, kriter, oneri, destek, durum, detay = "") => satirlar.push({ grup, kriter, oneri, destek, durum, detay });

        // Eğitim: belirtilen asgari düzeylerin ortancası (grubun en az yarısının istediği düzey);
        // destek = en az bu düzeyi isteyenler
        const egitimler = kr.map((x) => x.egitim).filter((x) => x != null);
        if (egitimler.length) {
            const dag = sayim((x) => (x.egitim == null ? [] : [x.egitim]));
            const onerilen = ortanca(egitimler);
            const destek = egitimler.filter((e) => e >= onerilen).length;
            const farkli = Math.max(...egitimler) - Math.min(...egitimler) >= 2;
            ekle("Eğitim", "Asgari eğitim düzeyi", EGITIM_DUZEYLERI[onerilen], destek, onerilen === 0 ? "Şart yok" : durumAdi(destek),
                `${dag.sort((a, b) => b[0] - a[0]).map(([d, s]) => `${EGITIM_DUZEYLERI[d]} ${s}`).join(", ")}${farkli ? " · görüşler farklı" : ""}`);
        } else ekle("Eğitim", "Asgari eğitim düzeyi", "-", 0, "Veri yok");
        sayim((x) => x.egitimAlan).forEach(([alan, s]) => ekle("Eğitim", "Eğitim alanı", alan, s, durumAdi(s)));

        // Deneyim: belirtilen asgari sürelerin ortancası
        const sureler = kr.filter((x) => x.deneyimAy != null && !x.deneyimSartDegil).map((x) => x.deneyimAy);
        const sartDegil = kr.filter((x) => x.deneyimSartDegil).length;
        if (sureler.length || sartDegil) {
            const o = ortanca(sureler);
            const aralik = sureler.length > 1 ? ` (${ayMetni(Math.min(...sureler))} – ${ayMetni(Math.max(...sureler))})` : "";
            ekle("Deneyim", "Asgari deneyim süresi", sartDegil > sureler.length ? "Şart değil" : `${ayMetni(o)}${aralik}`, Math.max(sureler.length, sartDegil),
                sartDegil > sureler.length ? "Şart yok" : durumAdi(sureler.length), [sureler.length ? `${sureler.length} kişi süre belirtti` : "", sartDegil ? `${sartDegil} kişi "şart değil" dedi` : ""].filter(Boolean).join(" · ")
                + (sartDegil && sureler.length ? " · görüşler farklı" : ""));
        } else ekle("Deneyim", "Asgari deneyim süresi", "-", 0, "Veri yok");
        sayim((x) => x.sektor).forEach(([s, d]) => ekle("Deneyim", "Deneyim alanı", s, d, durumAdi(d)));

        // Sertifikalar
        const sertifikaYanit = kr.filter((x) => x.sertifikaCevap).length;
        const yokDiyen = kr.filter((x) => x.sertifikaYok).length;
        const sertifikalar = sayim((x) => x.sertifikalar);
        sertifikalar.forEach(([s, d]) => (ISE_GIRIS_BELGELERI.has(s) ? ekle("Belge", "Lisans / sertifika", s, d, "İşe girişte verilir", "ön şart değil")
            : ekle("Belge", "Lisans / sertifika", s, d, durumAdi(d))));
        if (!sertifikalar.length) ekle("Belge", "Lisans / sertifika", yokDiyen ? "Gerekmiyor" : "-", yokDiyen, yokDiyen ? "Şart yok" : "Veri yok", yokDiyen ? `${yokDiyen} kişi "yok" dedi` : "");
        else if (yokDiyen) satirlar[satirlar.length - 1].detay = `${yokDiyen} kişi "yok" dedi`;
        const digerSert = sayim((x) => x.digerSertifika.map((m) => m.replace(/\s+/g, " ")));
        if (digerSert.length) ekle("Belge", "Diğer belgeler", digerSert.slice(0, 4).map(([m]) => m).join("; "), digerSert[0][1], "Tercih", "sözlükte olmayan ifadeler");

        // Yetkinlikler
        sayim((x) => x.yetkinlikler).forEach(([y, d]) => {
            const tanim = YETKINLIKLER.find((t) => t.ad === y);
            ekle(tanim.tur === "Teknik" ? "Teknik yetkinlik" : "Davranışsal yetkinlik", "Yetkinlik", y, d, d / n >= 0.5 ? "Temel" : "Tercih");
        });
        sayim((x) => x.sistemler).slice(0, 6).forEach(([s, d]) => ekle("Teknik yetkinlik", "Sistem / program", s, d, durumAdi(d)));

        // Fiziksel gereksinim ve çalışma koşulları
        const fiz = ortanca(kr.map((x) => x.fiziksel));
        if (fiz != null) ekle("Çalışma koşulları", "Fiziksel efor", `%${fiz} (${fiz >= 60 ? "yüksek" : fiz >= 30 ? "orta" : "düşük"})`, kr.filter((x) => x.fiziksel != null).length, "Bilgi");
        const ayakta = kr.filter((x) => x.ayakta).length;
        if (ayakta) ekle("Çalışma koşulları", "Uzun süre ayakta çalışma", "Var", ayakta, "Bilgi");
        sayim((x) => x.faktorler).filter(([, d]) => d / n >= 0.25).forEach(([f, d]) => ekle("Çalışma koşulları", "Ortam koşulu", f, d, "Bilgi"));
        const gun = sayim((x) => (x.haftalikGun ? [x.haftalikGun] : []))[0];
        if (gun) ekle("Çalışma koşulları", "Haftalık çalışma", `${gun[0]} gün`, gun[1], "Bilgi");
        const mesai = kr.filter((x) => x.fazlaMesai).length;
        if (mesai) ekle("Çalışma koşulları", "Fazla mesai", "Olabilir", mesai, "Bilgi");
        const nobet = kr.filter((x) => x.nobet).length;
        if (nobet) ekle("Çalışma koşulları", "Nöbet", "Olabilir", nobet, "Bilgi");

        // Uyum süresi
        const isbasi = kr.map((x) => x.isbasiAy).filter((x) => x != null);
        ekle("Uyum", "İş başı eğitim süresi", isbasi.length ? ayMetni(ortanca(isbasi)) : "-", isbasi.length, isbasi.length ? "Bilgi" : "Veri yok",
            isbasi.length > 1 ? `${ayMetni(Math.min(...isbasi))} – ${ayMetni(Math.max(...isbasi))}` : "");

        const eksik = [];
        if (!egitimler.length) eksik.push("eğitim düzeyi");
        if (!sureler.length && !sartDegil) eksik.push("deneyim");
        if (!sertifikaYanit) eksik.push("sertifika");
        if (!kr.some((x) => x.yetkinlikler.length)) eksik.push("yetkinlik");
        if (!isbasi.length) eksik.push("iş başı süresi");
        const celiski = satirlar.filter((s) => s.detay.includes("görüşler farklı")).map((s) => s.kriter);
        return { n, satirlar, eksik, celiski };
    }

    function iseAlimGruplari(liste) {
        const grup = durum.iseAlimGrup;
        const harita = new Map();
        liste.forEach((k) => {
            const ad = grup === "kademe" ? kademe(k) : grupDegeri(k, "unvan_pozisyon") || "(ünvan yok)";
            if (!harita.has(ad)) harita.set(ad, []);
            harita.get(ad).push(k);
        });
        const sira = (ad) => (grup === "kademe" ? KADEME_SIRASI.indexOf(ad) : 0);
        return [...harita.entries()].map(([ad, kisiler]) => ({ ad, kisiler, kademe: grup === "kademe" ? ad : kademe(kisiler[0]) }))
            .sort((a, b) => sira(a.ad) - sira(b.ad) || KADEME_SIRASI.indexOf(a.kademe) - KADEME_SIRASI.indexOf(b.kademe) || karsilastir(a.ad, b.ad));
    }

    const DURUM_RENK = { "Zorunlu (öneri)": "kirmizi", "Temel": "kirmizi", "Tercih": "", "Şart yok": "yesil", "Veri yok": "", "Bilgi": "yesil" };

    function iseAlimProfilHtml(baslik, kisiler) {
        const p = iseAlimProfili(kisiler);
        const satir = p.satirlar.map((s) => [s.grup, s.kriter, s.oneri, { t: `${s.destek}/${p.n}`, h: `${s.destek}/${p.n}`, s: "admin-sayi" },
            etiketHucre(s.durum, DURUM_RENK[s.durum] ?? ""), s.detay || ""]);
        return `<div class="admin-iseal-profil">
            ${altBaslik(`${baslik}: işe alım profili`, `${p.n} görüşmeden${p.n === 1 ? "; tek görüşme, kesin kriter için yetersiz" : ""}`)}
            ${p.eksik.length ? `<p class="admin-mesaj uyari">Veri eksik: ${esc(p.eksik.join(", "))}. Bu kriterler için görüşmeci ya da birim yöneticisiyle netleştirin.</p>` : ""}
            ${p.celiski.length ? `<p class="admin-mesaj uyari">Görüşler farklı: ${esc(p.celiski.join(", "))}. Yönetici kararı gerekir.</p>` : ""}
            ${tabloHtml(["Konu", "Kriter", "Öneri", "Destek", "Durum", "Ayrıntı"], satir)}
        </div>`;
    }

    function iseAlimAnalizi(liste) {
        const gruplar = iseAlimGruplari(liste);
        const kisaListe = (satirlar, fn, sinir = 4) => satirlar.filter(fn).slice(0, sinir).map((s) => s.oneri).join(", ");
        const basliklar = ["Pozisyon", "Kademe", "Görüşülen", "Asgari eğitim", "Eğitim alanı", "Deneyim", "Belgeler", "Temel yetkinlikler", "Fiziksel efor", "İş başı", "Veri eksiği / çelişki"];
        const matris = gruplar.map((g) => {
            const p = iseAlimProfili(g.kisiler);
            const bul = (kriter) => p.satirlar.find((s) => s.kriter === kriter);
            const zorunluMu = (s) => s.durum === "Zorunlu (öneri)" || s.durum === "Temel";
            const uyari = [...p.eksik.map((e) => `${e} yok`), ...p.celiski.map((c) => `${c}: görüşler farklı`)].join("; ");
            return [
                { t: g.ad, h: `<button type="button" class="admin-kisi-link" data-iseal-ac="${esc(g.ad)}">${esc(g.ad)}</button>` },
                g.kademe, { t: String(p.n), h: String(p.n), s: "admin-sayi" },
                bul("Asgari eğitim düzeyi")?.oneri || "-",
                kisaListe(p.satirlar, (s) => s.kriter === "Eğitim alanı" && zorunluMu(s)) || kisaListe(p.satirlar, (s) => s.kriter === "Eğitim alanı", 2) || "-",
                bul("Asgari deneyim süresi")?.oneri || "-",
                kisaListe(p.satirlar, (s) => s.kriter === "Lisans / sertifika" && zorunluMu(s))
                    || (kisaListe(p.satirlar, (s) => s.kriter === "Lisans / sertifika" && s.durum === "Tercih", 3) ? `${kisaListe(p.satirlar, (s) => s.kriter === "Lisans / sertifika" && s.durum === "Tercih", 3)} (tercih)` : "-"),
                kisaListe(p.satirlar, (s) => s.kriter === "Yetkinlik" && zorunluMu(s), 5) || "-",
                bul("Fiziksel efor")?.oneri || "-",
                bul("İş başı eğitim süresi")?.oneri || "-",
                uyari ? { t: uyari, h: `<span class="admin-etiket">${esc(uyari)}</span>` } : "-"
            ];
        });
        const secili = gruplar.find((g) => g.ad === durum.iseAlimSecim) || gruplar[0];
        durum.iseAlimSecim = secili?.ad || null;
        return {
            html: `<div class="admin-tanim-arac">
                    <div class="admin-cipler">${[["unvan", "Ünvana göre"], ["kademe", "Kademeye göre"]].map(([id, ad]) =>
                        `<button type="button" class="admin-cip-btn${durum.iseAlimGrup === id ? " secili" : ""}" data-iseal-grup="${id}">${ad}</button>`).join("")}</div>
                </div>
                <p class="admin-not">Eğitim, deneyim, sertifika ve yetkinlik cevapları standart kalemlere çevrilir ("etkili iletişim", "güçlü iletişim" → İletişim).
                    Grubun en az yarısının istediği kriter "Zorunlu (öneri)" / "Temel", daha azının istediği "Tercih" olur. Destek sütunu kaç görüşmede geçtiğini gösterir;
                    tek görüşmeli ünvanlarda <strong>Kademeye göre</strong> görünüm daha güvenilirdir. Kesin kriter, birim yöneticisinin onayıyla belirlenmelidir.
                    Ünvan yazımlarını Ad Eşleme sekmesinde birleştirebilirsiniz.</p>
                ${tabloHtml(basliklar, matris)}
                ${secili ? iseAlimProfilHtml(secili.ad, secili.kisiler) : ""}`,
            csv: csvVerisi(basliklar, matris)
        };
    }

    // =====================================================================
    // Eğitim ihtiyaçları. Form kişinin sahip olduğu belge ve eğitimleri sormadığı için
    // kişisel yetkinlik açığı ölçülemez; ihtiyaçlar riskler, ortam koşulları, kullanılan
    // ekipman, olası hatalar, uyum süresi, yönetim sorumluluğu ve yedeklilikten çıkarılır.
    // =====================================================================
    const ONCELIKLER = ["Düşük", "Orta", "Yüksek"];
    const EGITIM_TURLERI = {
        isg: "İSG (riske özel)", gida: "Gıda güvenliği / kalite", mesleki: "Mesleki / teknik", sistem: "Sistem / bilgisayar",
        yonetim: "Yönetim ve liderlik", gelisim: "İletişim ve koordinasyon", uyum: "Uyum / iş başı", capraz: "Çapraz eğitim (yedek)"
    };
    const TEMEL_ISG = "Temel İSG eğitimi (yasal, periyodik)";
    // İşe girişte tüm çalışanlara verilen eğitimler ihtiyaç listesine alınmaz (temel İSG, hijyen / sanitasyon)
    const ISE_GIRIS_NOTU = "Temel İSG ve hijyen / sanitasyon eğitimi işe girişte tüm çalışanlara verildiği için ihtiyaç listesinde yer almaz.";
    const ISE_GIRIS_BELGELERI = new Set(["Hijyen belgesi"]);

    const FAKTOR_EGITIM = {
        kimyasal: "Kimyasal madde güvenliği ve KKD kullanımı",
        soguk: "Soğuk ortamda güvenli çalışma ve KKD",
        gurultu: "Gürültüye karşı korunma ve kulak koruyucu",
        ergonomi: "Ergonomi ve doğru çalışma duruşu",
        sicak: "Sıcak ortamda güvenli çalışma",
        toz: "Toza karşı korunma ve solunum koruyucu"
    };

    // Olası hata -> eğitim konusu (ilk eşleşen; özelden genele sıralı)
    const HATA_KONULARI = [
        ["Glaze uygulaması ve kontrolü", "mesleki", ["glaze", "buzla"]],
        ["Etiketleme ve izlenebilirlik (lot)", "gida", ["etiket", "lot", "izlenebil"]],
        ["Tartım, dara ve kasa okutma", "mesleki", ["terazi", "dara", "tarti", "okut", "kasa kayd", "kasa takib", "kilo"]],
        ["Kesim teknikleri ve ürün standartları", "mesleki", ["kesim", "kesil", "fileto", "kalibre", "boyla"]],
        ["Puantaj, PDKS ve bordro süreçleri", "mesleki", ["puantaj", "pdks", "tahakkuk", "bordro", "hakedis", "izin"]],
        ["İş kazası süreçleri ve bildirimi", "isg", ["is kazasi", "kaza", "isg"]],
        ["Yasal bildirimler ve mevzuat", "mesleki", ["sgk", "bildirim", "yasal", "mevzuat", "kimlik"]],
        ["Muhasebe kayıtları ve fatura", "mesleki", ["muhasebe", "fatura", "odeme", "irsaliye", "cari"]],
        ["Stok ve depo yönetimi", "mesleki", ["stok", "sayim", "depo"]],
        ["Hijyen ve sanitasyon uygulaması (tekrar)", "gida", ["hijyen", "temizlik", "sanitasyon", "kontaminas"]],
        ["Paketleme standartları", "mesleki", ["paket", "vakum", "ambalaj"]],
        ["Sevkiyat ve sipariş hazırlama", "mesleki", ["sevkiyat", "yukle", "siparis", "tir", "nakil", "tonaj", "ihracat"]],
        ["Ürün ayrımı, kasa ve palet düzeni", "mesleki", ["kasa", "strafor", "palet", "karis", "pula", "yanlis balig", "ayni str"]],
        ["Güvenli çalışma ve KKD kullanımı", "isg", ["koruma", "kkd", "dusur", "kapi", "arac", "kaygan"]],
        ["Makine kullanımı ve ayarları", "mesleki", ["makine", "iqf", "ayar", "cihaz"]],
        ["Kalite kontrol ve ölçüm", "gida", ["kontrol", "olcum", "sicaklik", "gramaj", "metal", "numune", "kalite", "analiz", "test", "uygun"]],
        ["Kayıt, veri girişi ve dokümantasyon", "mesleki", ["evrak", "dokuman", "kayit", "form", "tutanak", "belge", "rapor", "veri", "bilgi gir", "fts", "dikkat"]],
        ["Üretim planı ve süreç takibi", "mesleki", ["uretim", "plan", "proses", "surec"]]
    ];

    const kidemAy = (c) => {
        const yil = sayiyaCevir(c.calisma_yil), ay = sayiyaCevir(c.calisma_ay);
        if (Number.isNaN(yil) && Number.isNaN(ay)) return null;
        return (Number.isNaN(yil) ? 0 : yil * 12) + (Number.isNaN(ay) ? 0 : ay);
    };
    const tabloMetni = (satirlar, alanlar) => (Array.isArray(satirlar) ? satirlar : []).map((r) => alanlar.map((a) => r?.[a] ?? "").join(" ")).join(" ");

    function hataKonusu(hata) {
        const n = metinNormal(hata);
        const es = HATA_KONULARI.find(([, , kokler]) => iceriyor(n, kokler).length);
        return es ? { konu: es[0], tur: es[1] } : { konu: `İşe özgü uygulama: ${metinKisalt(String(hata).trim(), 50)}`, tur: "mesleki" };
    }

    // Bir kişinin olası hataları: konu, öncelik ve gerekçe
    function hataIhtiyaclari(k) {
        return (k.cevaplar.olasi_hatalar || []).filter((r) => varMi(r.hata)).map((r) => {
            const eden = FARK_EDEN.filter(([id]) => isaretli(r[id])).map(([id, ad]) => ({ id, ad }));
            const nedenler = [];
            if (isaretli(r.disi)) nedenler.push("kurum dışına yansıyor");
            if (isaretli(r.ghayir)) nedenler.push("giderilemiyor");
            if (eden.length === 1 && eden[0].id === "kendisi") nedenler.push("yalnızca kendisi fark ediyor");
            return {
                ...hataKonusu(r.hata), hata: String(r.hata).trim(), eden: eden.map((e) => e.ad), sorun: String(r.sorun ?? "").trim(),
                oncelik: nedenler.length ? 2 : 1, neden: nedenler.length ? nedenler.join(", ") : "olası hata"
            };
        });
    }

    // Bölüm / ünvan adına bağlı olduğundan Ad Eşleme sözlüğü değişince sıfırlanır (sozlukYaz)
    let egitimOnbellek = new WeakMap();
    function egitimIhtiyaclari(k) {
        if (egitimOnbellek.has(k)) return egitimOnbellek.get(k);
        const c = k.cevaplar;
        const ihtiyac = new Map();
        const ekle = (konu, tur, oncelik, neden) => {
            const x = ihtiyac.get(konu) || { konu, tur, oncelik: 0, nedenler: [] };
            x.oncelik = Math.max(x.oncelik, oncelik);
            if (neden && !x.nedenler.includes(neden)) x.nedenler.push(neden);
            ihtiyac.set(konu, x);
        };
        const kazaYuksek = c.risk_kaza_siddet === "Yüksek" || c.risk_kaza_siklik === "Yüksek";
        const meslekYuksek = isaretli(c.risk_meslek_var) && (c.risk_meslek_siddet === "Yüksek" || c.risk_meslek_siklik === "Yüksek");

        // İSG (temel İSG işe girişte verilir; burada yalnız riske özel eğitimler)
        const faktorler = new Set((c.ortam_faktor || []).map((x) => String(x).split(":")[1]));
        Object.entries(FAKTOR_EGITIM).forEach(([f, konu]) => {
            if (faktorler.has(f)) ekle(konu, "isg", meslekYuksek || (f === "kimyasal" && kazaYuksek) ? 2 : 1, `ortam koşulu: ${SORULAR.find((s) => s.id === "ortam_faktor")?.secenekler.find((o) => o.deger === f)?.etiket || f}`);
        });
        if (isaretli(c.risk_trafik_var)) ekle("Güvenli sürüş ve trafik", "isg", c.risk_trafik_siddet === "Yüksek" ? 2 : 1, "trafik kazası riski");
        const ekipman = metinNormal((c.araclar || []).join(" "));
        if (iceriyor(ekipman, ["forklift"]).length) ekle("Forklift operatörlüğü (belgeli)", "isg", 2, "forklift kullanıyor");
        if (iceriyor(ekipman, ["transpalet", "handlift", "akulu", "palet kald"]).length) ekle("Transpalet / handlift güvenli kullanım", "isg", 1, "transpalet / handlift kullanıyor");
        if (iceriyor(ekipman, ["bicak", "makas", "testere"]).length) ekle("Kesici alet güvenliği", "isg", kazaYuksek ? 2 : 1, "kesici alet kullanıyor");

        // Gıda güvenliği (hijyen / sanitasyon işe girişte verilir; burada yalnız kalite sistemleri)
        const kaliteBelge = kisiKriterleri(k).sertifikalar.filter((s) => /HACCP|BRC|IFS|ISO|Gıda güvenliği|Helal|GlobalG|ASC/.test(s));
        if (kaliteBelge.length) ekle("Kalite ve gıda güvenliği sistemleri", "gida", 1, `pozisyon için belirtilen: ${kaliteBelge.join(", ")}`);

        // Olası hatalardan
        hataIhtiyaclari(k).forEach((h) => ekle(h.konu, h.tur, h.oncelik, `hata: ${metinKisalt(h.hata, 60)} (${h.neden})`));

        // Uyum
        const kidem = kidemAy(c);
        const kr = kisiKriterleri(k);
        if (kidem != null && kr.isbasiAy != null && kidem < kr.isbasiAy) ekle("İş başı eğitimi ve oryantasyon", "uyum", 2, `pozisyonda ${ayMetni(kidem)}, iş başı süresi ${ayMetni(kr.isbasiAy)}`);
        else if (kidem != null && kr.deneyimAy && kidem < kr.deneyimAy) ekle("Mesleki gelişim programı", "uyum", 1, `pozisyonda ${ayMetni(kidem)}, istenen deneyim ${ayMetni(kr.deneyimAy)}`);

        // Yönetim
        const bagli = (sayiyaCevir(c.dogrudan_sayi) || 0) + (sayiyaCevir(c.dolayli_sayi) || 0);
        const yonetimMetni = metinNormal(`${tabloMetni(c.zor_yanlar, ["konu", "neden"])} ${c.aciklama_yararli || ""} ${c.sosyal_sorunlar || ""} ${c.yonetim_sorumlulugu || ""}`);
        if (c.liderlik_var === "Evet" || bagli > 0) {
            const sorun = iceriyor(yonetimMetni, ["personel yonet", "insan yonet", "motivasyon", "devamsiz", "disiplin", "tutanak", "caydirici", "ekip"]);
            ekle("Liderlik ve ekip yönetimi", "yonetim", sorun.length ? 2 : 1, sorun.length ? `zorluklarında: ${sorun.slice(0, 3).join(", ")}` : `${bagli || "bağlı"} personel yönetiyor`);
            if (iceriyor(yonetimMetni, ["disiplin", "tutanak", "savunma", "ihtar", "caydirici"]).length) ekle("Disiplin süreçleri ve iş hukuku", "yonetim", 1, "disiplin / tutanak sorunları belirtilmiş");
        }

        // Çapraz eğitim (yedeklilik)
        const yedekler = (Array.isArray(c.vekalet_eden) ? c.vekalet_eden : []).map((s) => String(s).trim()).filter((s) => s && !YOK_DEGER.test(s));
        if (!yedekler.length) {
            const surekli = (c.gorevler || []).filter((g) => g.sa === "S").length;
            const ayniUnvan = sayiyaCevir(c.ayni_unvan_sayisi);
            const kritik = surekli >= 5 || bagli > 0 || ayniUnvan === 0;
            ekle("Çapraz eğitim: yedek yetiştirme", "capraz", kritik ? 2 : 1,
                ["vekâlet eden yok", surekli >= 5 ? `${surekli} sürekli görev` : "", bagli > 0 ? `${bagli} bağlı personel` : "", ayniUnvan === 0 ? "aynı ünvanda başka kimse yok" : ""].filter(Boolean).join(", "));
        }

        // Sistem ve iletişim
        const zorluk = metinNormal(`${tabloMetni(c.zor_yanlar, ["konu", "neden"])} ${c.yapilamayan_isler || ""}`);
        if (iceriyor(zorluk, ["bilgisayar", "excel", "program", "sistem"]).length) ekle("Bilgisayar, Excel ve kullanılan sistemler", "sistem", 1, "zorluklarında bilgisayar / sistem işleri geçiyor");
        if ((c.koordinasyon || []).some((r) => varMi(r.faaliyet))) ekle("Birimler arası iletişim ve koordinasyon", "gelisim", 1, "koordinasyon eksikliği belirtilmiş");
        if (c.bilgi_gelis === "Hayır") ekle("Birimler arası iletişim ve koordinasyon", "gelisim", 1, "ihtiyaç duyduğu bilgi zamanında gelmiyor");

        const sonuc = [...ihtiyac.values()].sort((a, b) => b.oncelik - a.oncelik || karsilastir(a.konu, b.konu));
        egitimOnbellek.set(k, sonuc);
        return sonuc;
    }

    const oncelikHucre = (o) => etiketHucre(ONCELIKLER[o], o === 2 ? "kirmizi" : o === 1 ? "" : "yesil");
    const EGITIM_UYARI = `Form, çalışanın sahip olduğu belge ve aldığı eğitimleri sormadığı için bu liste kişisel yetkinlik ölçümü değildir;
        riskler, ortam koşulları, kullanılan ekipman, olası hatalar, uyum süresi, yönetim sorumluluğu ve yedeklilikten çıkarılan önerilerdir.
        Planlamadan önce kişilerin mevcut belge ve eğitim kayıtlarıyla karşılaştırın.`;

    function egitimPlaniAnalizi(liste) {
        const konular = new Map();
        liste.forEach((k) => egitimIhtiyaclari(k).forEach((x) => {
            const m = konular.get(x.konu) || { konu: x.konu, tur: x.tur, oncelik: 0, kisiler: [], yuksek: 0, bolumler: new Map(), nedenler: new Map() };
            m.oncelik = Math.max(m.oncelik, x.oncelik);
            m.kisiler.push(k);
            if (x.oncelik === 2) m.yuksek++;
            const b = alanDegeri(k, "bolum") || "(bölüm yok)";
            m.bolumler.set(b, (m.bolumler.get(b) || 0) + 1);
            x.nedenler.forEach((n) => { const kisa = n.replace(/^hata: .*\((.*)\)$/, "hata ($1)"); m.nedenler.set(kisa, (m.nedenler.get(kisa) || 0) + 1); });
            konular.set(x.konu, m);
        }));
        const satirlar = [...konular.values()].sort((a, b) => b.oncelik - a.oncelik || b.yuksek - a.yuksek || b.kisiler.length - a.kisiler.length);
        const basliklar = ["Eğitim konusu", "Tür", "Öncelik", "Kişi", "Yüksek öncelikli", "Bölümler", "Gerekçe", "Kişiler"];
        const tablo = satirlar.map((m) => [m.konu, EGITIM_TURLERI[m.tur], oncelikHucre(m.oncelik),
            { t: String(m.kisiler.length), h: String(m.kisiler.length), s: "admin-sayi" }, { t: String(m.yuksek), h: m.yuksek ? String(m.yuksek) : "-", s: "admin-sayi" },
            [...m.bolumler.entries()].sort((a, b) => b[1] - a[1]).map(([b, n]) => `${b} ${n}`).join(", "),
            [...m.nedenler.entries()].sort((a, b) => b[1] - a[1]).slice(0, 3).map(([n, s]) => `${n}${s > 1 ? ` (${s})` : ""}`).join("; "),
            m.konu === TEMEL_ISG ? { t: "tüm çalışanlar", h: `<span class="admin-not">tüm çalışanlar</span>` } : kisilerHucre(m.kisiler)]);
        // Bölüm × tür: en az bir ihtiyacı olan kişi sayısı (ısı tonu bölümdeki kişi oranına göre)
        const turler = Object.keys(EGITIM_TURLERI);
        const bolumler = new Map();
        liste.forEach((k) => { const b = alanDegeri(k, "bolum") || "(bölüm yok)"; if (!bolumler.has(b)) bolumler.set(b, []); bolumler.get(b).push(k); });
        const matris = [...bolumler.entries()].sort((a, b) => b[1].length - a[1].length).map(([b, ks]) => [`${b} (${ks.length})`, ...turler.map((t) => {
            const n = ks.filter((k) => egitimIhtiyaclari(k).some((x) => x.tur === t && x.konu !== TEMEL_ISG)).length;
            return { ...isiHucre(n ? (n / ks.length) * 100 : null), t: String(n), h: n ? String(n) : "-" };
        })]);
        return {
            html: `<p class="admin-not">${EGITIM_UYARI}</p><p class="admin-not">${ISE_GIRIS_NOTU}</p>
                ${altBaslik("Eğitim planı", `${satirlar.length} konu; yüksek öncelikli önce`)}${tabloHtml(basliklar, tablo)}
                ${altBaslik("Bölüm ve eğitim türü", "ihtiyacı olan kişi sayısı (işe giriş eğitimleri hariç; koyu = bölümün büyük kısmı)")}
                ${tabloHtml(["Bölüm", ...turler.map((t) => EGITIM_TURLERI[t])], matris)}`,
            csv: csvVerisi(basliklar, tablo)
        };
    }

    function egitimKisiAnalizi(liste) {
        const satirlar = siraliKisiler(liste).map((k) => ({ k, x: egitimIhtiyaclari(k).filter((i) => i.konu !== TEMEL_ISG) }))
            .sort((a, b) => b.x.filter((i) => i.oncelik === 2).length - a.x.filter((i) => i.oncelik === 2).length || b.x.length - a.x.length);
        const basliklar = ["Kişi", "Ünvan", "Bölüm", "Yüksek", "Orta", "Önerilen eğitimler"];
        const tablo = satirlar.map(({ k, x }) => [kisiHucre(k), alanDegeri(k, "unvan_pozisyon") || "-", alanDegeri(k, "bolum") || "-",
            { t: String(x.filter((i) => i.oncelik === 2).length), h: String(x.filter((i) => i.oncelik === 2).length), s: "admin-sayi" },
            { t: String(x.filter((i) => i.oncelik === 1).length), h: String(x.filter((i) => i.oncelik === 1).length), s: "admin-sayi" },
            { t: x.map((i) => `${i.konu} [${ONCELIKLER[i.oncelik]}]`).join("; "),
                h: x.map((i) => `<span title="${esc(i.nedenler.join("; "))}">${i.oncelik === 2 ? "<strong>" : ""}${esc(i.konu)}${i.oncelik === 2 ? "</strong>" : ""}</span>`).join(" · ") || "-" }]);
        return {
            html: `<p class="admin-not">${ISE_GIRIS_NOTU} Kalın olanlar yüksek önceliklidir; gerekçe için konunun üzerine gelin.</p>
                ${tabloHtml(basliklar, tablo)}`,
            csv: csvVerisi(basliklar, tablo)
        };
    }

    function egitimHataAnalizi(liste) {
        const satirlar = [];
        liste.forEach((k) => hataIhtiyaclari(k).forEach((h) => satirlar.push({ k, h })));
        satirlar.sort((a, b) => b.h.oncelik - a.h.oncelik || karsilastir(a.h.konu, b.h.konu));
        const basliklar = ["Kişi", "Bölüm", "Olası hata", "Fark eden", "Yol açtığı sorun", "Önerilen eğitim", "Öncelik", "Gerekçe"];
        const tablo = satirlar.map(({ k, h }) => [kisiHucre(k), alanDegeri(k, "bolum") || "-", h.hata, h.eden.join(", ") || "-", h.sorun || "-", h.konu,
            oncelikHucre(h.oncelik), h.neden]);
        const konular = new Map();
        satirlar.forEach(({ h }) => konular.set(h.konu, (konular.get(h.konu) || 0) + 1));
        const ozel = satirlar.filter(({ h }) => h.konu.startsWith("İşe özgü")).length;
        return {
            html: `<p class="admin-not">Her olası hata, metnindeki anahtar kelimeye göre bir eğitim konusuna bağlanır. Kurum dışına yansıyan, giderilemeyen ya da yalnızca kişinin
                kendisinin fark edebildiği hatalar yüksek önceliklidir. ${ozel ? `${ozel} hata genel bir konuya bağlanamadı ("İşe özgü uygulama").` : ""}</p>
                ${tabloHtml(["Eğitim konusu", "Hata sayısı"], [...konular.entries()].sort((a, b) => b[1] - a[1]).map(([kn, n]) => [kn, { t: String(n), h: String(n), s: "admin-sayi" }]))}
                ${altBaslik("Tüm olası hatalar")}${tabloHtml(basliklar, tablo, "Olası hata cevabı yok.")}`,
            csv: csvVerisi(basliklar, tablo)
        };
    }

    function egitimUyumAnalizi(liste) {
        const uyum = yetkinlikAnalizi(liste);
        // İç eğitmen adayları: eğitim verme yetkisi ya da eğitmenlik ifadesi + en az 2 yıl kıdem
        const adaylar = siraliKisiler(liste).map((k) => {
            const c = k.cevaplar;
            const kidem = kidemAy(c);
            const neden = [];
            if ((c.yetkiler || []).includes("y_egitim")) neden.push("eğitim verme yetkisi");
            if (iceriyor(metinNormal(`${alanDegeri(k, "unvan_pozisyon")} ${c.yonetim_sorumlulugu || ""} ${c.harici_isler || ""}`), ["egitim", "egitmen", "ogret", "yetistir", "rehber"]).length) neden.push("eğitim / yetiştirme görevi belirtilmiş");
            return { k, kidem, neden };
        }).filter((a) => a.neden.length && (a.kidem == null || a.kidem >= 24))
            .sort((a, b) => (b.kidem ?? 0) - (a.kidem ?? 0));
        return {
            html: `${altBaslik("Uyum süreci", "pozisyondaki süre ile iş başı eğitimi ve istenen deneyim")}${uyum.html}
                ${altBaslik("İç eğitmen adayları", "eğitim yetkisi ya da yetiştirme görevi olan, en az 2 yıl kıdemli çalışanlar")}
                ${tabloHtml(["Kişi", "Ünvan", "Bölüm", "Kıdem", "Gerekçe"], adaylar.map((a) => [kisiHucre(a.k), alanDegeri(a.k, "unvan_pozisyon") || "-", alanDegeri(a.k, "bolum") || "-",
                    ayMetni(a.kidem), a.neden.join(", ")]), "Aday bulunamadı.")}`,
            csv: uyum.csv
        };
    }

    // =====================================================================
    // Performans standartları: formda gösterge sorusu çoğunlukla boş olduğundan
    // göstergeler görevler, gönderilen belgeler, yapılan kontroller, olası hatalar,
    // yönetim sorumluluğu ve risklerden önerilir. Hedefler taslaktır.
    // =====================================================================
    const PERF_BOYUTLARI = ["Verimlilik", "Kalite", "Zamanlılık", "Uyum ve kontrol", "Yönetim", "Güvenlik", "Beyan edilen"];

    // Görev / gösterge metninde ölçülebilir büyüklük ipuçları
    const PERF_IPUCLARI = [
        ["Üretim miktarı (ton / kasa / adet)", ["tonaj", "ton ", "kasa sayi", "kilo", "miktar", "adet"]],
        ["Verim ve fire oranı", ["verim", "fire", "randiman"]],
        ["Şikayet ve uygunsuzluk sayısı", ["sikayet", "uygunsuz", "iade"]]
    ];

    const siklikMetni = (g) => [g.gunluk, g.belirli, g.duzensiz].map((v) => String(v ?? "").trim()).filter(Boolean).join(" / ")
        .replace(/^(x|X)$/, "Günlük");

    // Kişinin yazdığı göstergeler ("Ölçülmüyor", "yok" gibi cevaplar elenir)
    const beyanGostergeleri = (c) => listeMaddeleri(String(c.performans_gostergeleri ?? "").replace(/\n/g, ","))
        .filter((m) => varMi(m) && !/^(olculm|olcum yok|yok|hayir)/.test(siklikNormal(m).trim()));

    const perfOnbellek = new WeakMap();
    function kisiGostergeleri(k) {
        if (perfOnbellek.has(k)) return perfOnbellek.get(k);
        const c = k.cevaplar;
        const ustAmir = String(c.ust_amir_pozisyonu ?? "").trim() || "üst amir";
        const liste = [];
        const ekle = (boyut, gosterge, olcut, siklik, olcen, kaynak) => liste.push({ boyut, gosterge, olcut, siklik, olcen, kaynak });

        // Verimlilik: zaman payı en yüksek 3 görev (adet ve işlem başı süre ölçüt olur)
        const y = isYuku(k);
        (c.gorevler || []).map((g, i) => ({ g, s: y.satirlar[i] })).filter(({ g, s }) => varMi(g.gorev) && s?.yuzde != null)
            .sort((a, b) => b.s.yuzde - a.s.yuzde).slice(0, 3).forEach(({ g, s }) => {
                const adet = sayiyaCevir(g.adet);
                const dakika = gorevDakika(g.yuzde);
                const coklu = !Number.isNaN(adet) && adet > 1;
                const olcut = [coklu ? `${dk(adet)} adet` : "", !Number.isNaN(dakika) ? `${coklu ? "işlem başı" : "süre"} ~${dk(dakika)} dk` : "", "eksiksiz ve zamanında"]
                    .filter(Boolean).join("; ");
                ekle("Verimlilik", `Ana görev: ${metinKisalt(String(g.gorev).trim(), 90)}`, olcut, siklikMetni(g) || "-", ustAmir, `2.1 görev (zaman payı ${yuzdeMetni(s.yuzde)})`);
            });
        const gorevMetni = metinNormal(`${(c.gorevler || []).map((g) => g.gorev).join(" ")} ${c.ciktilar || ""}`);
        PERF_IPUCLARI.forEach(([ad, kokler]) => {
            if (iceriyor(gorevMetni, kokler).length) ekle("Verimlilik", ad, "dönemsel hedefle karşılaştırılır", "Aylık", ustAmir, "görev / çıktı metni");
        });

        // Kalite: olası hatalar
        (c.olasi_hatalar || []).filter((r) => varMi(r.hata)).forEach((r) => {
            const eden = FARK_EDEN.filter(([id]) => isaretli(r[id])).map(([, ad]) => ad);
            const disi = isaretli(r.disi);
            ekle("Kalite", `Hata sayısı: ${metinKisalt(String(r.hata).trim(), 80)}`, disi ? "hedef 0; kurum dışına yansıyan her hata kayda alınır" : "hedef 0; tekrarında düzeltici faaliyet",
                "Aylık", eden.filter((e) => e !== "Kendisi").join(", ") || ustAmir, "4.7.1 olası hata");
        });

        // Zamanlılık: gönderilen belge ve raporlar
        (c.giden_belgeler || []).filter((r) => varMi(r.belge)).forEach((r) => {
            const yer = birimAdi(r.yer_amac);
            ekle("Zamanlılık", `${metinKisalt(String(r.belge).trim(), 70)} zamanında iletimi`, "%100 zamanında ve eksiksiz",
                String(r.siklik ?? "").trim() || "-", yer || ustAmir, "3.1.2 giden belge");
        });

        // Uyum ve kontrol: kişinin yaptığı kontroller
        const kontrolEden = (c.kontrol_tablosu || []).map((r) => String(r.kontrol ?? "").trim()).find((v) => varMi(v) && v !== "X" && v.toLowerCase() !== "x");
        (c.is_kontrolleri || []).filter((r) => varMi(r.tur)).forEach((r) => {
            ekle("Uyum ve kontrol", `Kontrol uygulama: ${metinKisalt(String(r.tur).trim(), 80)}`, "tanımlı sıklıkta yapılıp kayda alınma oranı %100",
                String(r.siklik ?? "").trim() || "-", kontrolEden || ustAmir, "3.2 kontrol");
        });

        // Yönetim
        const bagli = (sayiyaCevir(c.dogrudan_sayi) || 0) + (sayiyaCevir(c.dolayli_sayi) || 0);
        if (c.liderlik_var === "Evet" || bagli > 0) {
            ekle("Yönetim", "Ekip devamsızlık oranı", "dönemsel hedefin altında (PDKS kaydı)", "Aylık", ustAmir, "9. liderlik");
            ekle("Yönetim", "Ekip hedef gerçekleşme / verimi", "birim hedefine göre", "Aylık", ustAmir, "9. liderlik");
            ekle("Yönetim", "Ekip eğitim ve oryantasyon tamamlama", "planlanan eğitimlerin %100'ü", "Üç aylık", "İnsan Kaynakları", "9. liderlik");
        }

        // Güvenlik
        const sahada = (c.ortamlar || []).some((o) => ["atolye", "depo", "dis", "lab"].includes(o));
        if (sahada || RISK_SEVIYE.includes(c.risk_kaza_siddet)) {
            ekle("Güvenlik", "İş kazası ve ramak kala sayısı", "hedef 0; her olay kayda alınır", "Aylık", "İSG birimi", "4.6 risk / ortam");
            ekle("Güvenlik", "KKD ve hijyen kurallarına uyum", "saha denetiminde uygunsuzluk 0", "Haftalık", "İSG / Kalite", "4.6 ortam koşulları");
        }

        // Kişinin kendi beyan ettiği göstergeler
        beyanGostergeleri(c).forEach((m) => {
            ekle("Beyan edilen", m.trim(), varMi(c.mevcut_performans) ? `mevcut: ${metinKisalt(String(c.mevcut_performans).trim(), 60)}` : "hedef belirlenmeli", "-", ustAmir, "2.8.2 gösterge");
        });

        perfOnbellek.set(k, liste);
        return liste;
    }

    // Grup: benzer göstergeler birleşir (aynı boyutta, kelime benzerliği >= 0,6), destek sayılır
    function grupGostergeleri(kisiler) {
        const gruplar = [];
        kisiler.forEach((k) => kisiGostergeleri(k).forEach((g) => {
            const kume = kelimeKumesi(g.gosterge);
            let m = gruplar.find((x) => x.boyut === g.boyut && (x.anahtar === kucuk(g.gosterge) || benzerlik(x.kume, kume) >= 0.6));
            if (!m) { m = { ...g, anahtar: kucuk(g.gosterge), kume, kisiler: new Set(), sikliklar: new Map(), olcenler: new Map() }; gruplar.push(m); }
            m.kisiler.add(k.id);
            if (g.siklik && g.siklik !== "-") m.sikliklar.set(g.siklik, (m.sikliklar.get(g.siklik) || 0) + 1);
            if (g.olcen) m.olcenler.set(g.olcen, (m.olcenler.get(g.olcen) || 0) + 1);
        }));
        const enCok = (harita, varsayilan) => [...harita.entries()].sort((a, b) => b[1] - a[1])[0]?.[0] || varsayilan;
        return gruplar.map((m) => ({ ...m, destek: m.kisiler.size, siklik: enCok(m.sikliklar, m.siklik), olcen: enCok(m.olcenler, m.olcen) }))
            .sort((a, b) => PERF_BOYUTLARI.indexOf(a.boyut) - PERF_BOYUTLARI.indexOf(b.boyut) || b.destek - a.destek);
    }

    // Boyut başına en çok desteklenen göstergeler (kişi seçiminde hepsi)
    function standartSatirlari(secim) {
        const tek = secim.kisiler.length === 1;
        const sayac = {};
        return grupGostergeleri(secim.kisiler).filter((g) => {
            sayac[g.boyut] = (sayac[g.boyut] || 0) + 1;
            return tek || sayac[g.boyut] <= (g.boyut === "Kalite" || g.boyut === "Verimlilik" ? 6 : 4);
        });
    }

    function performansBelgeHtml(secim, kimlik = true) {
        const n = secim.kisiler.length;
        const satirlar = standartSatirlari(secim);
        const olcen = PERF_BOYUTLARI.filter((b) => satirlar.some((s) => s.boyut === b));
        return `<article class="admin-tanim"${kimlik ? ' id="perfBelge"' : ""}>
            <h2>Performans Standartları: ${esc(secim.baslik)}</h2>
            <p class="admin-not">${n === 1 ? `${esc(secim.kisiler[0].ad)} ile yapılan görüşmeden` : `${n} görüşmeden birleştirildi`} · hedefler taslaktır; birim yöneticisiyle
                kesinleştirilmeli ve gerçekleşen değerler dönem sonunda doldurulmalıdır.</p>
            ${olcen.map((b) => `<h3>${esc(b)}</h3>
                <table class="admin-tanim-tablo"><thead><tr><th>Gösterge</th><th>Ölçüt / hedef önerisi</th><th>Sıklık</th><th>Ölçen</th>${n > 1 ? "<th>Destek</th>" : ""}<th>Gerçekleşen</th></tr></thead><tbody>
                ${satirlar.filter((s) => s.boyut === b).map((s) => `<tr><td>${esc(s.gosterge)}</td><td>${esc(s.olcut)}</td><td>${esc(s.siklik)}</td><td>${esc(s.olcen)}</td>
                    ${n > 1 ? `<td class="admin-sayi">${s.destek}/${n}</td>` : ""}<td></td></tr>`).join("")}
                </tbody></table>`).join("") || `<p class="admin-not">Gösterge üretilecek veri yok.</p>`}
        </article>`;
    }

    function perfStandartAnalizi(liste) {
        const secenekler = tanimSecenekleri(liste);
        const secim = secenekler.find((s) => s.id === durum.perfSecim) || secenekler.find((s) => s.id.startsWith("d:")) || secenekler[0];
        durum.perfSecim = secim.id;
        const satirlar = standartSatirlari(secim);
        const basliklar = ["Boyut", "Gösterge", "Ölçüt / hedef önerisi", "Sıklık", "Ölçen", "Destek", "Kaynak"];
        const tablo = satirlar.map((s) => [s.boyut, s.gosterge, s.olcut, s.siklik, s.olcen,
            { t: `${s.destek}/${secim.kisiler.length}`, h: `${s.destek}/${secim.kisiler.length}`, s: "admin-sayi" }, s.kaynak]);
        return {
            html: `<div class="admin-tanim-arac">
                    <select class="input" data-perf-sec aria-label="Performans standardı için ünvan, kademe ya da kişi seçin">${secenekler.map((s) =>
                        `<option value="${esc(s.id)}" ${s.id === secim.id ? "selected" : ""}>${esc(s.ad)}</option>`).join("")}</select>
                    <button type="button" class="button secondary small" data-perf-word>Değerlendirme formu (Word)</button>
                    <button type="button" class="button ghost small" data-perf-toplu="u">Tüm ünvanlar (Word)</button>
                    <button type="button" class="button ghost small" data-perf-toplu="d">Tüm kademeler (Word)</button>
                </div>
                <p class="admin-not">Göstergeler; zaman payı en yüksek görevlerden (verimlilik), olası hatalardan (kalite), gönderilen belgelerden (zamanlılık), yapılan kontrollerden
                    (uyum), bağlı personelden (yönetim) ve çalışma ortamından (güvenlik) önerilir; kişinin kendi yazdığı göstergeler ayrıca gösterilir. "Ölçen", hatayı fark eden
                    taraf, belgenin gittiği birim ya da üst amirdir. Word formunda "Gerçekleşen" sütunu dönem değerlendirmesi için boş bırakılır.</p>
                ${performansBelgeHtml(secim)}`,
            csv: csvVerisi(basliklar, tablo)
        };
    }

    function perfDurumAnalizi(liste) {
        const ham = (k) => String(k.cevaplar.performans_olcum ?? "").trim() || "(boş)";
        const sayi = (fn) => liste.filter(fn).length;
        const bolumler = new Map();
        liste.forEach((k) => { const b = alanDegeri(k, "bolum") || "(bölüm yok)"; if (!bolumler.has(b)) bolumler.set(b, []); bolumler.get(b).push(k); });
        const basliklar = ["Bölüm", "Kişi", "Ölçülüyor", "Kısmen", "Ölçülmüyor", "Cevapsız", "Beyan edilen göstergeler", "Önerilen gösterge (kişi başı ort.)"];
        const tablo = [...bolumler.entries()].sort((a, b) => b[1].length - a[1].length).map(([b, ks]) => {
            const say = (d) => ks.filter((k) => ham(k) === d).length;
            const beyan = enSik(ks.flatMap((k) => beyanGostergeleri(k.cevaplar)));
            const ort = ks.reduce((t, k) => t + kisiGostergeleri(k).length, 0) / ks.length;
            return [b, { t: String(ks.length), h: String(ks.length), s: "admin-sayi" }, ...["Evet", "Kısmen", "Hayır", "(boş)"].map((d) => ({ t: String(say(d)), h: say(d) ? String(say(d)) : "-", s: "admin-sayi" })),
                beyan.join(", ") || "-", { t: ort.toFixed(1), h: ort.toFixed(1).replace(".", ","), s: "admin-sayi" }];
        });
        const gosterge = sayi((k) => beyanGostergeleri(k.cevaplar).length > 0);
        return {
            html: `<div class="admin-vurgu-kutu">${liste.length} kişiden <strong>${sayi((k) => ham(k) === "Hayır")}</strong> kişi faaliyet sonuçlarının ölçülmediğini,
                    <strong>${sayi((k) => ham(k) === "Evet")}</strong> kişi ölçüldüğünü, <strong>${sayi((k) => ham(k) === "Kısmen")}</strong> kişi kısmen ölçüldüğünü söylüyor;
                    yalnızca <strong>${gosterge}</strong> kişi bir gösterge yazmış. Performans standartları bu nedenle büyük ölçüde diğer cevaplardan önerilir.</div>
                ${tabloHtml(basliklar, tablo)}`,
            csv: csvVerisi(basliklar, tablo)
        };
    }

    function perfWordIndir() {
        const belge = document.getElementById("perfBelge");
        if (!belge) return;
        const ad = siklikNormal(belge.querySelector("h2")?.textContent.replace("Performans Standartları:", "") || "").replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "");
        wordBelgesiIndir(belge.innerHTML, `performans-standartlari-${ad || "taslak"}.doc`, "Performans Standartları");
    }

    function perfTopluWordIndir(tur) {
        const secenekler = tanimSecenekleri(filtreliKayitlar()).filter((s) => s.id.startsWith(`${tur}:`));
        if (!secenekler.length) return;
        const kapak = `<h1>Performans Standartları (${tur === "u" ? "ünvan" : "kademe"} bazında)</h1>
            <p class="admin-not">${bugun()} · ${secenekler.length} ${tur === "u" ? "ünvan" : "kademe"} · görüşmelerden üretilmiş taslaktır; hedefler birim yöneticileriyle kesinleştirilmelidir.</p>
            <ol>${secenekler.map((s) => `<li>${esc(s.baslik)} (${s.kisiler.length} görüşme)</li>`).join("")}</ol>`;
        const govde = [kapak, ...secenekler.map((s) => performansBelgeHtml(s, false))].join(`<br clear="all" style="page-break-before:always">`);
        wordBelgesiIndir(govde, `performans-standartlari-${tur === "u" ? "unvan" : "kademe"}-${secenekler.length}-${bugun()}.doc`, "Performans Standartları");
        mesajGoster(`${secenekler.length} ${tur === "u" ? "ünvanın" : "kademenin"} performans standardı tek Word dosyasına indirildi (filtreler uygulandı).`);
    }

    // =====================================================================
    // 5. bölüm: İşin analizi (5.1 - 5.13)
    // =====================================================================
    const evetHayir = (metin) => {
        const n = siklikNormal(metin).trim();
        if (!n || anlamsizMi(metin)) return null;
        if (/^(hayir|yok|yoktur|gerek yok|ihtiyac yok)\b/.test(n)) return "Hayır";
        return "Evet";
    };
    // 5.9: "Yeterli değil" / "Hayır" -> Yetersiz; "Yeterli" / "Evet" -> Yeterli
    const yeterlilik = (metin) => {
        const n = siklikNormal(metin).trim();
        if (!n || anlamsizMi(metin)) return null;
        if (/yeterli degil|yetersiz|^hayir|^degil|eksik/.test(n)) return "Yetersiz";
        if (/yeterli|^evet/.test(n)) return "Yeterli";
        return null;
    };
    const tabloSatirlari = (c, alan, anaSutun) => (Array.isArray(c[alan]) ? c[alan] : []).filter((r) => varMi(r?.[anaSutun]));
    const maddeler = (metin) => listeMaddeleri(String(metin ?? "").replace(/\s\/\s|\n/g, ",")).filter((m) => varMi(m) && m.length > 2);

    const ONERI_TEMALARI = [
        ["Ücret, prim ve yan haklar", ["maas", "ucret", "prim", "ikramiye", "zam ", "zamlar", "yan hak", "alisveris", "cek", "kart", "yakacak", "kidem tazminat", "kidem fark", "promosyon", "odul", "hediye", "erzak", "yardim"]],
        ["Performans değerlendirme ve kariyer", ["performans", "geri bildirim", "tesvik", "yilin personel", "ayin personel", "unvan ver", "formenlik", "formen yetistir", "kariyer", "basarili calisan", "degerlendir", "terfi"]],
        ["İşe alım ve personel niteliği", ["ise alim", "secilmesi", "secim", "yetenekli", "istekli", "bilgili", "ahlak", "nitelik", "yetersiz kal", "kabiliyetsiz", "ozverili", "umursamaz", "yeni baslayan", "is yeterlili", "severek yapan"]],
        ["Eğitim ve yetkinlik", ["egitim", "egitil", "yetkin", "bilgilendir", "ogret", "oryantasyon"]],
        ["Görev, yetki ve sorumluluk netliği", ["gorev tanim", "sorumluluk", "yetki", "gorev dagil", "talimat", "hiyerarsi", "cerceve", "net ", "kendi gorev", "odaklan", "yapmasi gereken", "bekliyor", "ofiste"]],
        ["Personel sayısı ve iş gücü planı", ["personel eksik", "personel yetersiz", "eleman", "kadro", "istihdam", "devamsiz", "izinli", "raporlu", "is gucu", "erkek personel", "personel sayi", "gelmeyen", "gelmedig", "personel alim"]],
        ["Ekipman, sistem ve altyapı", ["ekipman", "makine", "makina", "cihaz", "bakim", "ariza", "depo", "alan", "fayans", "otomat", "handlift", "transpalet", "terazi", "fotograf", "soyunma", "dolap", "kiyafet", "malzeme",
            "teknoloj", "sistem", "pdks", "fts", "excel", "strec", "sabitleyici", "bant", "fotosel", "musluk", "sandalye", "havalandirma", "bicak", "e posta", "tesis"]],
        ["Planlama ve koordinasyon", ["plan", "koordin", "toplanti", "organizas", "teslim", "aktarim", "devir", "duzen", "karmas", "mesai", "zaman", "gumruk", "tedarik", "uzak", "iletil"]],
        ["Yönetim, iletişim ve adalet", ["yonetici", "yonetim", "amir", "iletisim", "adil", "adalet", "esit", "takim", "ekip calis", "gorus", "oneri", "istek", "uyum", "uzlas", "ic ice", "sef", "mudur"]],
        ["Disiplin ve kurallar", ["disiplin", "disipsiz", "tutanak", "yaptirim", "caydirici", "kural", "yasak", "lacka", "huzur", "lakayit", "kisisel is", "uyar", "calin"]],
        ["Kalite, hijyen ve standartlar", ["kalite", "hijyen", "standart", "prosedur", "fire", "israf", "atik", "soguk zincir", "yabanci madde", "capraz", "zincir", "kontrol", "temizlik"]],
        ["Sosyal olanaklar ve motivasyon", ["mola", "yemek", "dogum gun", "dogumgun", "etkinlik", "sosyal", "motivas", "aidiyet", "cay ", "su icil", "ozel gun", "bayram", "resmi gun", "tatil", "yilbasi", "mangal", "icecek", "tabak", "tabildot", "psikoloji"]],
        ["İSG ve çalışma ortamı", ["is kazasi", "guvenl", "kkd", "kaygan", "isg", "soguk", "gurultu", "calisma kosul", "yorgun"]]
    ];
    const temalariBul = (metin) => {
        const n = metinNormal(metin);
        return ONERI_TEMALARI.filter(([, kok]) => iceriyor(n, kok).length).map(([ad]) => ad);
    };

    // Kişinin ana bölümü (Üretim, Kalite…) ve alt bölümü (Fileto, Donuk…): Organizasyon sekmesindeki yapıya göre;
    // formda bölüm / departman ters ya da eksik yazılmışsa da doğru yere düşer
    function kisiBirimleri(liste) {
        const { birimler, bilgi } = etkinYapi();
        const m = new Map();
        liste.forEach((k) => {
            const r = birimKontrolu(k, bilgi, birimler);
            let ana = r.yeniD || r.d || r.b || "(bölüm yok)";
            let alt = r.yeniB && birimKey(r.yeniB) !== birimKey(ana) ? r.yeniB : "";
            // İki alana da ana bölüm yazılmışsa ("Kalite" / "Üretim") bölüm alanındaki esas alınır
            if (alt && bilgi(alt).tur === "departman") { ana = alt; alt = ""; }
            m.set(k.id, { ana, alt });
        });
        return m;
    }
    const grupla = (liste, anahtar) => {
        const m = new Map();
        liste.forEach((k) => { const a = anahtar(k); if (!m.has(a)) m.set(a, []); m.get(a).push(k); });
        return [...m.entries()].sort((a, b) => b[1].length - a[1].length || karsilastir(a[0], b[0]));
    };
    // En alt birim: alt bölüm, yoksa ana bölüm (ör. "Fileto", "Kalite")
    // Alt bölümü olmayanlar (şef, vardiya amiri gibi bölüm düzeyindeki roller) ana bölüm adıyla gruplanır
    function bolumGruplari(liste) {
        const b = kisiBirimleri(liste);
        return grupla(liste, (k) => b.get(k.id).alt || b.get(k.id).ana);
    }
    function anaBolumGruplari(liste) {
        const b = kisiBirimleri(liste);
        return grupla(liste, (k) => b.get(k.id).ana);
    }
    const sayiHucresi = (n, bos = "-") => ({ t: String(n), h: n ? String(n) : bos, s: "admin-sayi" });

    // Fiziksel iş tarifleri (cinsiyet kelimesi kullanılmaz; kriter işin gerektirdiği efordur)
    const FIZIKSEL_IHTIYAC_KOKLERI = ["kaldir", "tasi", "palet", "livar", "agir", "buzlama", "buz tas", "yuk tas", "cekme", "depo personel"];
    function isAnalizOzet(liste) {
        const kisiSatir = (ks) => {
            const mem = ks.map((k) => parseFloat(k.cevaplar.memnuniyet)).filter((x) => !Number.isNaN(x));
            const say = (fn) => ks.filter(fn).length;
            const ekKisi = ks.reduce((t, k) => {
                const istenen = sayiyaCevir(String(k.cevaplar.kac_kisi ?? "").match(/\d+/)?.[0]);
                const mevcut = (sayiyaCevir(k.cevaplar.ayni_unvan_sayisi) || 0) + 1;
                return t + (!Number.isNaN(istenen) && istenen > mevcut && istenen < 50 ? istenen - mevcut : 0);
            }, 0);
            return {
                n: ks.length,
                mem: mem.length ? mem.reduce((a, b) => a + b, 0) / mem.length : null,
                dusuk: say((k) => ["1", "2"].includes(String(k.cevaplar.memnuniyet))),
                sikinti: say((k) => evetHayir(k.cevaplar.personel_sikintisi) === "Evet"),
                // İşi tarif eder, kişiyi değil: personel ihtiyacı fiziksel bir iş (palet, buz, taşıma) için belirtilmişse
                fiziksel: say((k) => evetHayir(k.cevaplar.personel_sikintisi) !== "Hayır" && iceriyor(metinNormal(`${k.cevaplar.personel_sikintisi || ""} ${k.cevaplar.eleman_yeterli_mi || ""}`), FIZIKSEL_IHTIYAC_KOKLERI).length > 0),
                yetersiz: say((k) => yeterlilik(k.cevaplar.eleman_yeterli_mi) === "Yetersiz"),
                devamsiz: say((k) => iceriyor(metinNormal(`${k.cevaplar.eleman_yeterli_mi || ""} ${k.cevaplar.personel_sikintisi || ""} ${k.cevaplar.iyilestirme_engelleri || ""}`), ["devamsiz", "gelmeyen", "izinli", "raporlu"]).length > 0),
                ekKisi,
                org: say((k) => evetHayir(k.cevaplar.org_degisikligi) === "Evet"),
                devret: ks.reduce((t, k) => t + tabloSatirlari(k.cevaplar, "yapilmamasi", "is").filter((r) => !YOK_DEGER.test(String(r.is).trim())).length, 0)
            };
        };
        const basliklar = ["Bölüm", "Kişi", "Memnuniyet (1-5)", "Memnuniyeti düşük (1-2)", "Personel sıkıntısı var", "Fiziksel iş için eleman ihtiyacı", "Eleman yetersiz", "Devamsızlık / izin sorunu", "İstenen ek kişi (5.7)", "Organizasyon değişikliği isteyen", "Devredilmesi istenen iş (5.1)"];
        const satir = (ad, x) => ([ad, sayiHucresi(x.n), { t: x.mem == null ? "" : x.mem.toFixed(1), h: x.mem == null ? "-" : x.mem.toFixed(1).replace(".", ","), s: "admin-sayi" },
                sayiHucresi(x.dusuk), sayiHucresi(x.sikinti), sayiHucresi(x.fiziksel), sayiHucresi(x.yetersiz), sayiHucresi(x.devamsiz), sayiHucresi(x.ekKisi), sayiHucresi(x.org), sayiHucresi(x.devret)]);
        const tablo = [...bolumGruplari(liste).map(([b, ks]) => satir(b, kisiSatir(ks))), satir("Toplam", kisiSatir(liste))];
        const t = kisiSatir(liste);
        return {
            html: `<div class="admin-vurgu-kutu">${liste.length} kişiden <strong>${t.sikinti}</strong> kişi personel sıkıntısı (${t.fiziksel} kişi fiziksel iş için eleman ihtiyacı),
                    <strong>${t.yetersiz}</strong> kişi eleman yetersizliği, <strong>${t.devamsiz}</strong> kişi devamsızlık / izin kaynaklı aksama belirtiyor;
                    <strong>${t.org}</strong> kişi organizasyon değişikliği istiyor. Ortalama memnuniyet ${t.mem == null ? "-" : t.mem.toFixed(1).replace(".", ",")} / 5.</div>
                <p class="admin-not"><strong>Kapsam.</strong> Bu bölüm (formun 5. bölümü; F-02 v2.0'da Bölüm 12) iş değerlemesine girmez ve görev tanımına yazılmaz;
                    organizasyon ve süreç iyileştirme girdisidir (İş Analizi Uygulayıcı El Kitabı, 1.1).</p>
                <p class="admin-not">"Fiziksel iş için eleman ihtiyacı": personel ihtiyacını palet, buz / livar, kaldırma ve taşıma gibi fiziksel işler için belirtenler.
                    İhtiyaç işin gerektirdiği fiziksel eforla tanımlanır, cinsiyetle değil (eşit davranma ilkesi).</p>
                <p class="admin-not">"İstenen ek kişi", 5.7'de yazılan sayının aynı ünvandaki mevcut kişi sayısını (kendisi dahil) aştığı kadardır; yalnızca sayı yazılmış cevaplardan hesaplanır.</p>
                ${tabloHtml(basliklar, tablo)}`,
            csv: csvVerisi(basliklar, tablo)
        };
    }

    function isAnalizGorevDagilimi(liste) {
        const birim = birimSozlugu();
        const satirlar = [];
        liste.forEach((k) => {
            tabloSatirlari(k.cevaplar, "yapilmamasi", "is").filter((r) => !YOK_DEGER.test(String(r.is).trim()))
                .forEach((r) => satirlar.push({ k, tur: "5.1 Kişiye verilen", is: String(r.is).trim(), neden: String(r.neden ?? "").trim(), kadro: String(r.kadro ?? "").trim() }));
            tabloSatirlari(k.cevaplar, "birim_yapilmamasi", "hizmet").filter((r) => !YOK_DEGER.test(String(r.hizmet).trim()))
                .forEach((r) => satirlar.push({ k, tur: "5.4 Birimde yapılan", is: String(r.hizmet).trim(), neden: String(r.neden ?? "").trim(), kadro: "" }));
        });
        const hedef = new Map();
        satirlar.filter((s) => s.kadro && varMi(s.kadro)).forEach((s) => {
            const a = birim.anahtar(s.kadro);
            if (!a) return;
            const x = hedef.get(a) || { isler: [], kisiler: [] };
            x.isler.push(s.is);
            x.kisiler.push(s.k);
            hedef.set(a, x);
        });
        const basliklar = ["Kaynak", "Kişi", "Bölüm", "İş", "Neden", "Hangi kadro yapmalı"];
        const tablo = satirlar.map((s) => [s.tur, kisiHucre(s.k), alanDegeri(s.k, "bolum") || "-", s.is, s.neden || "-", s.kadro || "-"]);
        return {
            html: `<p class="admin-not">Kişinin kendi görevi olmadığını düşündüğü işler (5.1) ve birimde yapılmaması gerektiği düşünülen faaliyetler (5.4).
                    Görev tanımları netleştirilirken bu işlerin hangi kadroya ait olacağı karara bağlanmalıdır.</p>
                ${altBaslik("Devredilmesi önerilen kadro", "5.1'de 'hangi kadro yapmalı' cevabına göre")}
                ${tabloHtml(["Önerilen kadro / birim", "İş sayısı", "Öneren kişiler", "İşler"], [...hedef.entries()].sort((a, b) => b[1].isler.length - a[1].isler.length).map(([a, x]) =>
                    [birim.ad(a), sayiHucresi(x.isler.length), kisilerHucre(tekilKisiler(x.kisiler)), [...new Set(x.isler)].map((i) => metinKisalt(i, 60)).join(" · ")]), "Kadro önerisi yok.")}
                ${altBaslik("Tüm cevaplar", `${satirlar.length} iş`)}${tabloHtml(basliklar, tablo, "Cevap yok.")}`,
            csv: csvVerisi(basliklar, tablo)
        };
    }

    function isAnalizIhtiyaclar(liste) {
        const satirlar = [];
        liste.forEach((k) => {
            const c = k.cevaplar;
            maddeler(c.yapilamayan_isler).filter((m) => !YOK_DEGER.test(m)).forEach((m) => satirlar.push({ k, tur: "5.2 Yapılamayan iş", metin: m, ek: "" }));
            tabloSatirlari(c, "yeni_hizmetler", "hizmet").filter((r) => !YOK_DEGER.test(String(r.hizmet).trim()))
                .forEach((r) => satirlar.push({ k, tur: "5.3 Yeni hizmet önerisi", metin: String(r.hizmet).trim(), ek: varMi(r.neden) ? String(r.neden).trim() : "" }));
            tabloSatirlari(c, "koordinasyon", "faaliyet").filter((r) => !YOK_DEGER.test(String(r.faaliyet).trim()))
                .forEach((r) => satirlar.push({ k, tur: "5.5 Koordinasyon eksikliği", metin: String(r.faaliyet).trim(),
                    ek: [varMi(r.neden) ? `neden: ${String(r.neden).trim()}` : "", varMi(r.cozum) ? `çözüm: ${String(r.cozum).trim()}` : ""].filter(Boolean).join(" · ") }));
        });
        const temaSay = new Map();
        satirlar.forEach((s) => temalariBul(`${s.metin} ${s.ek}`).forEach((t) => {
            const x = temaSay.get(t) || { n: 0, kisiler: new Set() };
            x.n++;
            x.kisiler.add(s.k.id);
            temaSay.set(t, x);
        }));
        const basliklar = ["Tür", "Kişi", "Bölüm", "Konu", "Neden / çözüm", "Tema"];
        const tablo = satirlar.map((s) => [s.tur, kisiHucre(s.k), alanDegeri(s.k, "bolum") || "-", s.metin, s.ek || "-", temalariBul(`${s.metin} ${s.ek}`).join(", ") || "-"]);
        return {
            html: `${altBaslik("Temalar", "yapılamayan işler, yeni hizmet önerileri ve koordinasyon sorunlarında")}
                ${tabloHtml(["Tema", "Madde", "Kişi"], [...temaSay.entries()].sort((a, b) => b[1].kisiler.size - a[1].kisiler.size).map(([t, x]) => [t, sayiHucresi(x.n), sayiHucresi(x.kisiler.size)]), "Tema bulunamadı.")}
                ${altBaslik("Tüm maddeler", `${satirlar.length} madde`)}${tabloHtml(basliklar, tablo, "Cevap yok.")}`,
            csv: csvVerisi(basliklar, tablo)
        };
    }

    function isAnalizOneriler(liste) {
        const KAYNAKLAR = [["verimlilik_onerileri", "5.10 Verimlilik önerisi"], ["performans_artirma", "5.11 Performans önerisi"], ["iyilestirme_engelleri", "5.12 Engel"]];
        const satirlar = [];
        liste.forEach((k) => KAYNAKLAR.forEach(([alan, tur]) => maddeler(k.cevaplar[alan]).filter((m) => !YOK_DEGER.test(m))
            .forEach((m) => satirlar.push({ k, tur, metin: m, tema: temalariBul(m) }))));
        const temalar = ONERI_TEMALARI.map(([ad]) => ad);
        const temaKisi = (t, tur) => new Set(satirlar.filter((s) => s.tema.includes(t) && (!tur || s.tur === tur)).map((s) => s.k.id)).size;
        const ozet = temalar.map((t) => [t, sayiHucresi(temaKisi(t)), ...KAYNAKLAR.map(([, tur]) => sayiHucresi(temaKisi(t, tur)))])
            .filter((r) => r[1].t !== "0").sort((a, b) => Number(b[1].t) - Number(a[1].t));
        const bolumMatris = bolumGruplari(liste).map(([b, ks]) => {
            const idler = new Set(ks.map((k) => k.id));
            return [`${b} (${ks.length})`, ...temalar.map((t) => {
                const n = new Set(satirlar.filter((s) => idler.has(s.k.id) && s.tema.includes(t)).map((s) => s.k.id)).size;
                return { ...isiHucre(n ? (n / ks.length) * 100 : null), t: String(n), h: n ? String(n) : "-" };
            })];
        });
        const basliklar = ["Tür", "Kişi", "Bölüm", "Madde", "Tema"];
        const tablo = satirlar.map((s) => [s.tur, kisiHucre(s.k), alanDegeri(s.k, "bolum") || "-", s.metin, s.tema.join(", ") || "-"]);
        const temasiz = satirlar.filter((s) => !s.tema.length).length;
        return {
            html: `<p class="admin-not">Öneriler (5.10, 5.11) ve engeller (5.12) maddelere ayrılıp anahtar kelimeye göre temalara bağlanır; bir madde birden çok temaya girebilir.
                    ${temasiz ? `${temasiz} madde bir temaya bağlanamadı (tabloda "-").` : ""} Sayılar, temadan söz eden kişi sayısıdır.</p>
                ${tabloHtml(["Tema", "Kişi", ...KAYNAKLAR.map(([, t]) => t)], ozet, "Cevap yok.")}
                ${altBaslik("Bölüm ve tema", "koyu = bölümün büyük kısmı")}${tabloHtml(["Bölüm", ...temalar], bolumMatris)}
                ${altBaslik("Tüm maddeler", `${satirlar.length} madde`)}${tabloHtml(basliklar, tablo, "Cevap yok.")}`,
            csv: csvVerisi(basliklar, tablo)
        };
    }

    function isAnalizOrganizasyon(liste) {
        const ROLLER = [["Şef", ["sef"]], ["Formen / formen yardımcısı", ["formen"]], ["Takım lideri", ["takim lider", "lider"]], ["Sorumlu", ["sorumlu"]],
            ["Müdür", ["mudur"]], ["Vardiya amiri / şefi", ["vardiya"]], ["Yardımcı / ek personel", ["yardimci", "personel", "eleman"]]];
        const satirlar = liste.map((k) => ({ k, cevap: String(k.cevaplar.org_degisikligi ?? "").trim(), durum: evetHayir(k.cevaplar.org_degisikligi) }))
            .filter((s) => s.durum === "Evet");
        const rolSay = new Map();
        satirlar.forEach((s) => ROLLER.filter(([, kok]) => iceriyor(metinNormal(s.cevap), kok).length).forEach(([ad]) => {
            const x = rolSay.get(ad) || [];
            x.push(s.k);
            rolSay.set(ad, x);
        }));
        const hayir = liste.filter((k) => evetHayir(k.cevaplar.org_degisikligi) === "Hayır").length;
        const basliklar = ["Kişi", "Ünvan", "Bölüm", "Öneri (5.13)"];
        const tablo = satirlar.map((s) => [kisiHucre(s.k), alanDegeri(s.k, "unvan_pozisyon") || "-", alanDegeri(s.k, "bolum") || "-", s.cevap]);
        return {
            html: `<p class="admin-not">${satirlar.length} kişi organizasyon şemasında değişiklik istiyor, ${hayir} kişi gerek görmüyor. Önerilerde geçen roller:</p>
                ${tabloHtml(["Önerilen / sözü geçen rol", "Kişi", "Öneren"], [...rolSay.entries()].sort((a, b) => b[1].length - a[1].length).map(([r, ks]) =>
                    [r, sayiHucresi(tekilKisiler(ks).length), kisilerHucre(tekilKisiler(ks))]), "Rol önerisi yok.")}
                ${altBaslik("Öneriler")}${tabloHtml(basliklar, tablo, "Değişiklik öneren yok.")}`,
            csv: csvVerisi(basliklar, tablo)
        };
    }

    // =====================================================================
    // Çalışma iklimi: psikolojik taciz (mobbing) ve sosyal sorun işaretleri.
    // Beyanlar doğrulanmamıştır; isimler varsayılan olarak gizlenir.
    // =====================================================================
    const IKLIM_KATEGORILERI = [
        { ad: "Psikolojik taciz / baskı", siddet: 2, kokler: ["mobbing", "yildirma", "psikolojik", "baski", "eziyet", "kovdur", "isten cikar", "tehdit", "rahatsizlik yarat", "rahatsiz ed"] },
        { ad: "Aşağılama / alay", siddet: 2, kokler: ["alay", "kucuk dusur", "asagila", "hakaret", "bagir", "kufur", "azarla"] },
        { ad: "Ayrımcılık / kayırma", siddet: 1, kokler: ["ayrimci", "ayrim ", "ayrima", "adaletsiz", "esitsiz", "kayir", "torpil", "akraba", "koylu", "kayinco", "farkli tutum"] },
        { ad: "Çatışma / anlaşmazlık", siddet: 1, kokler: ["catisma", "anlasmazlik", "surtusme", "kavga", "tartisma", "husumet", "gerginlik"] },
        { ad: "Rol belirsizliği / çok amirlilik", siddet: 0, kokler: ["herkes tarafindan talimat", "birbirinden habersiz", "hiyerarsi", "gorev tanimin", "alan catismasi", "yetki karmasa"] },
        { ad: "İş yükü dağılımında adaletsizlik", siddet: 0, kokler: ["esit dagil", "adil calisma", "is yuku", "is dagilim", "personel dagilim", "esit olmadig", "esit deg"] },
        { ad: "İletişim sorunu", siddet: 0, kokler: ["iletisim sekli", "iletisim kur", "iletisim sorun", "iletisim eksik", "muhatap"] }
    ];
    const SIDDETLER = ["Düşük", "Orta", "Yüksek"];
    const IKLIM_METIN = [["sosyal_sorunlar", "4.6.2 Sosyal sorunlar"], ["aciklama_yararli", "4.9 Açıklamalar"], ["iyilestirme_engelleri", "5.12 Engeller"], ["eleman_yeterli_mi", "5.9 Eleman"]];
    const IKLIM_TABLO = [["birim_yapilmamasi", ["hizmet", "neden"], "5.4 Birimde yapılan"], ["zor_yanlar", ["konu", "neden"], "11. Zor yanlar"], ["yeni_hizmetler", ["hizmet", "neden"], "5.3 Yeni hizmet"]];

    const iklimOnbellek = new WeakMap();
    function iklimIsaretleri(k) {
        if (iklimOnbellek.has(k)) return iklimOnbellek.get(k);
        const c = k.cevaplar;
        const metinler = [
            ...IKLIM_METIN.map(([alan, kaynak]) => ({ kaynak, metin: String(c[alan] ?? "").trim() })),
            ...IKLIM_TABLO.flatMap(([alan, sutunlar, kaynak]) => (Array.isArray(c[alan]) ? c[alan] : [])
                .map((r) => ({ kaynak, metin: sutunlar.map((s) => String(r?.[s] ?? "").trim()).filter((x) => varMi(x)).join(" — ") })))
        ].filter((x) => varMi(x.metin) && !YOK_DEGER.test(x.metin));
        const bulgular = metinler.map((x) => ({ ...x, kategoriler: IKLIM_KATEGORILERI.filter((kt) => iceriyor(metinNormal(x.metin), kt.kokler).length) }))
            .filter((x) => x.kategoriler.length);
        const sosyal = String(c.sosyal_sorunlar ?? "").trim();
        const sosyalVar = varMi(sosyal) && !YOK_DEGER.test(sosyal) && !/^(yok|hayir|bulunmuyor)/.test(siklikNormal(sosyal).trim());
        if (sosyalVar && !bulgular.some((b) => b.kaynak.startsWith("4.6.2"))) bulgular.unshift({ kaynak: "4.6.2 Sosyal sorunlar", metin: sosyal, kategoriler: [] });
        const kategoriler = [...new Set(bulgular.flatMap((b) => b.kategoriler))];
        const sonuc = { bulgular, sosyalVar, kategoriler, siddet: kategoriler.length ? Math.max(...kategoriler.map((kt) => kt.siddet)) : sosyalVar ? 0 : -1 };
        iklimOnbellek.set(k, sonuc);
        return sonuc;
    }

    // ---- 4.6.2 sosyal sorunlar: yalnız bu sorunun cevapları (panel, rapor ve sunum aynı hesabı kullanır) ----
    function sosyalSorunlar(liste) {
        const birim = kisiBirimleri(liste);
        const kayitlar_ = siraliKisiler(liste).filter((k) => iklimIsaretleri(k).sosyalVar).map((k) => {
            const metin = String(k.cevaplar.sosyal_sorunlar ?? "").trim();
            const konular = IKLIM_KATEGORILERI.filter((kt) => iceriyor(metinNormal(metin), kt.kokler).length).map((kt) => kt.ad);
            return { k, metin, konular: konular.length ? konular : ["Diğer"], gecen: gecenKisiler(metin, k.ad), bolum: birim.get(k.id) };
        });
        const say = (dizi) => { const m = new Map(); dizi.forEach((x) => m.set(x, (m.get(x) || 0) + 1)); return [...m.entries()].sort((a, b) => b[1] - a[1] || karsilastir(a[0], b[0])); };
        const konu = say(kayitlar_.flatMap((x) => x.konular));
        const bolum = anaBolumGruplari(liste).map(([b, ks]) => [b, kayitlar_.filter((x) => x.bolum.ana === b).length, ks.length]).filter(([, n]) => n).sort((a, b) => b[1] - a[1]);
        // Aynı kişinin farklı yazımları ("Ezgi can / Ezgican / Ezgi Sinanoğlu", "Serdar / Serdal Kara") kayıtlı kişide birleşir
        const kayitli = kayitlar.map((k) => ({ ad: k.ad, a: adAnahtari(k.ad) })).filter((x) => x.a);
        const ayni = (x, y) => {
            if (x === y || x.replace(/ /g, "") === y.replace(/ /g, "")) return true;
            const [kisa, uzun] = [x.split(" "), y.split(" ")].sort((p, q) => p.length - q.length);
            if (kisa.length >= 2 && kisa.every((w) => uzun.includes(w))) return true;
            const en = Math.min(x.length, y.length);
            return en >= 8 && x.split(" ").at(-1)[0] === y.split(" ").at(-1)[0] && harfFarki(x, y) <= (en >= 12 ? 2 : 1);
        };
        const standart = (g) => { const k = kayitli.find((x) => ayni(x.a, g.anahtar)); return k ? { anahtar: k.a, ad: k.ad } : { anahtar: g.anahtar, ad: g.ad }; };
        const gecenMap = new Map();
        kayitlar_.forEach((x) => new Map(x.gecen.map((g) => { const st = standart(g); return [st.anahtar, st]; })).forEach((st, anahtar) => {
            const m = gecenMap.get(anahtar) || { ad: st.ad, n: 0 }; m.n++; gecenMap.set(anahtar, m);
        }));
        const gecen = [...gecenMap.values()].sort((a, b) => b.n - a.n || karsilastir(a.ad, b.ad)).map((x) => [x.ad, x.n]);
        return { kayitlar: kayitlar_, konu, bolum, gecen };
    }

    function sosyalAnalizi(liste) {
        const ss = sosyalSorunlar(liste);
        const kod = iklimKodlari(liste);
        const basliklar = ["Kişi", "Ünvan", "Bölüm", "Vardiya", "Konu", "4.6.2 cevabı"];
        const tablo = ss.kayitlar.map((x) => [kod.kisi(x.k), alanDegeri(x.k, "unvan_pozisyon") || "-", x.bolum.alt ? `${x.bolum.ana} / ${x.bolum.alt}` : x.bolum.ana,
            alanDegeri(x.k, "vardiya") || "-", x.konular.join(", "), isimGizle(x.metin)]);
        const sayiTablo = (b, dizi) => tabloHtml(b, dizi.map((r) => r.map((h, i) => (i ? { t: String(h), h: String(h), s: "admin-sayi" } : h))));
        return {
            html: `${iklimArac()}<div class="admin-vurgu-kutu">${liste.length} kişiden <strong>${ss.kayitlar.length}</strong> kişi 4.6.2'de bir sosyal sorun yazdı
                    ("Çalışma ortamında yaşadığınız sosyal sorunlar (ayrımcılık, alay, mobbing vb.)").</div>
                <p class="admin-not">Yalnız 4.6.2 cevapları; konu anahtar kelimeyle belirlenir, bir cevap birden çok konuya girebilir. Beyanlar doğrulanmamıştır;
                    İK / etik kurul süreciyle, ilgili taraflar dinlenerek ele alınmalıdır.</p>
                ${altBaslik("Konulara göre", "beyan sayısı")}${sayiTablo(["Konu", "Beyan"], ss.konu)}
                ${altBaslik("Bölümlere göre", "sorun yazan / görüşme")}${sayiTablo(["Bölüm", "Sorun yazan", "Görüşme"], ss.bolum)}
                ${altBaslik("Beyanlarda adı geçen kişiler", "kaç beyanda anıldığı")}${sayiTablo(["Kişi", "Beyan"], ss.gecen.map(([a, n], i) => [durum.iklimAnonim ? kod.harf(i) : a, n]))}
                ${altBaslik("Beyanlar")}${tabloHtml(basliklar, tablo, "4.6.2'de sosyal sorun yazan yok.")}`,
            csv: csvVerisi(basliklar, tablo)
        };
    }

    // ---- isim tanıma ve gizleme ----
    // Yer adı ya da sözcük olarak da kullanılan adlar tek başına kişi sayılmaz
    const ISIM_DISI = new Set(["aydin", "can", "deniz", "umut", "bulut", "yildiz", "kaya", "nur", "ay", "ozlem", "sevgi"]);
    // Amir adı alanına unvan yazılmış olabilir ("Vardiya amiri", "Üretim şefleri"): bunlar kişi adı sayılmaz
    const UNVAN_KELIMELERI = new Set(["amir", "amiri", "sef", "sefi", "sefleri", "mudur", "muduru", "muhendis", "muhendisi", "muhendisleri", "formen", "formeni", "sorumlu", "sorumlusu",
        "personel", "personeli", "vardiya", "uretim", "kalite", "bolum", "bolumu", "birim", "birimi", "isci", "departman", "ekip", "grubu", "grup", "hanim", "bey", "ve", "yardimci",
        "yardimcisi", "uzman", "uzmani", "merkez", "ik", "insan", "kaynaklari", "tum", "hepsi", "fabrika", "genel", "asci", "teknik", "servis", "depo", "sevkiyat", "fileto", "boylama", "donuk",
        "muhasebe", "finans", "butce", "planlama", "satinalma", "ihracat", "yemekhane", "mutfak", "guvenlik", "bakim", "lojistik", "idari", "isler"]);
    const trDesen = (kelime) => [...kelime].map((h) => ({ a: "[aâ]", c: "[cç]", g: "[gğ]", i: "[iıİI]", o: "[oö]", s: "[sş]", u: "[uüû]" })[h] || h).join("");

    let isimOnbellek = { anahtar: null, deger: null };
    function isimSozlugu() {
        const anahtar = kayitlar.map((k) => `${k.id}:${k.ad}:${k.cevaplar.ust_amir_ismi ?? ""}:${(k.cevaplar.diger_iletisim || []).map((r) => r.kisi).join(",")}`).join("|");
        if (isimOnbellek.anahtar === anahtar) return isimOnbellek.deger;
        const adlar = new Map();
        const ekle = (ham) => {
            const ad = String(ham ?? "").replace(/\([^)]*\)/g, " ").replace(/\s+/g, " ").trim();
            const parca = adAnahtari(ad).split(" ").filter(Boolean);
            if (parca.length < 2 || parca.length > 4 || anlamsizMi(ad) || parca.some((p) => UNVAN_KELIMELERI.has(p))) return;
            const anahtarAd = parca.join(" ");
            if (!adlar.has(anahtarAd)) adlar.set(anahtarAd, { ad, parca });
        };
        kayitlar.forEach((k) => { ekle(k.ad); ekle(k.cevaplar.ust_amir_ismi); (k.cevaplar.diger_iletisim || []).forEach((r) => ekle(r.kisi)); });
        const kisiler = [...adlar.entries()].map(([anahtarAd, x]) => ({ anahtar: anahtarAd, ...x }));
        // Ad (soyad dışındaki parçalar) benzersizse ve sözcük değilse tek başına da eşleşir
        const adSayisi = new Map();
        kisiler.forEach((p) => p.parca.slice(0, -1).forEach((a) => adSayisi.set(a, (adSayisi.get(a) || 0) + 1)));
        kisiler.forEach((p) => { p.tekAd = p.parca.slice(0, -1).filter((a) => a.length >= 4 && adSayisi.get(a) === 1 && !ISIM_DISI.has(a)); });
        // Gizleme deseni: tüm ad ve soyad parçaları (3+ harf), uzundan kısaya
        const parcalar = [...new Set(kisiler.flatMap((p) => p.parca).filter((a) => a.length >= 3 && !ISIM_DISI.has(a)))].sort((a, b) => b.length - a.length);
        // Kısa parçalar (3-4 harf: "Ali") yalnız tam kelime ya da kesmeli ekle eşleşir ("alınması" kişi adı değildir);
        // uzun parçalar kesmesiz ekleri de yakalar ("Serdara")
        const uzun = parcalar.filter((a) => a.length >= 5), kisa = parcalar.filter((a) => a.length < 5);
        const desen = parcalar.length ? new RegExp([
            uzun.length ? `(?<![\\p{L}])(?:${uzun.map(trDesen).join("|")})[\\p{L}'’]*` : "",
            kisa.length ? `(?<![\\p{L}])(?:${kisa.map(trDesen).join("|")})(?:['’][\\p{L}]*)?(?![\\p{L}])` : ""
        ].filter(Boolean).join("|"), "giu") : null;
        isimOnbellek = { anahtar, deger: { kisiler, desen } };
        return isimOnbellek.deger;
    }

    function gecenKisiler(metin, kendisi) {
        const n = metinNormal(metin);
        const { kisiler } = isimSozlugu();
        const ben = adAnahtari(kendisi);
        return kisiler.filter((p) => p.anahtar !== ben && (n.includes(` ${p.parca.join(" ")}`) || p.parca.slice(0, -1).some((a, i) => n.includes(` ${a} ${p.parca[i + 1]}`))
            || p.tekAd.some((a) => n.includes(` ${a} `))));
    }

    function isimGizle(metin) {
        const { desen } = isimSozlugu();
        if (!desen || !durum.iklimAnonim) return String(metin ?? "");
        return String(metin ?? "").replace(desen, "[isim]").replace(/\[isim\](\s+(\[isim\]|[A-ZÇĞİÖŞÜ][a-zçğıöşü]{1,2}(?![\p{L}])))+/gu, "[isim]");
    }

    // Gizli modda bildiren kişi "Görüşme #n" olarak, adı geçenler harf koduyla gösterilir
    function iklimKodlari(liste) {
        const kod = new Map(siraliKisiler(liste).map((k, i) => [k.id, `Görüşme #${i + 1}`]));
        return {
            kisi: (k) => (durum.iklimAnonim ? { t: kod.get(k.id), h: esc(kod.get(k.id)) } : kisiHucre(k)),
            harf: (i) => `Kişi ${String.fromCharCode(65 + (i % 26))}${i >= 26 ? Math.floor(i / 26) : ""}`
        };
    }

    const IKLIM_UYARI = `Bu görünüm görüşmelerdeki beyanlardan anahtar kelimeyle çıkarılan işaretleri gösterir; doğrulanmış bulgu değildir ve kimseyi suçlamak için tek başına
        kullanılamaz. Psikolojik taciz iddiaları kurumun İK / etik kurul süreciyle, ilgili taraflar dinlenerek ele alınmalıdır.
        İsimler gerekirse "İsimleri gizle" ile gizlenebilir.`;

    const iklimArac = () => `<div class="admin-tanim-arac"><div class="admin-cipler">
            <button type="button" class="admin-cip-btn${durum.iklimAnonim ? " secili" : ""}" data-iklim-anonim>İsimleri gizle</button></div></div>
        <p class="admin-mesaj uyari">${IKLIM_UYARI}</p>`;

    function iklimOzet(liste) {
        const satirlar = bolumGruplari(liste).map(([b, ks]) => {
            const is = ks.map(iklimIsaretleri);
            const mem = ks.map((k) => parseFloat(k.cevaplar.memnuniyet)).filter((x) => !Number.isNaN(x));
            return [`${b} (${ks.length})`, sayiHucresi(is.filter((x) => x.sosyalVar).length), sayiHucresi(is.filter((x) => x.siddet === 2).length),
                ...IKLIM_KATEGORILERI.map((kt) => {
                    const n = is.filter((x) => x.kategoriler.includes(kt)).length;
                    return { ...isiHucre(n ? (n / ks.length) * 100 : null), t: String(n), h: n ? String(n) : "-" };
                }),
                { t: mem.length ? (mem.reduce((a, c) => a + c, 0) / mem.length).toFixed(1) : "", h: mem.length ? (mem.reduce((a, c) => a + c, 0) / mem.length).toFixed(1).replace(".", ",") : "-", s: "admin-sayi" }];
        });
        const hepsi = liste.map(iklimIsaretleri);
        const kat = IKLIM_KATEGORILERI.map((kt) => [kt.ad, SIDDETLER[kt.siddet], sayiHucresi(hepsi.filter((x) => x.kategoriler.includes(kt)).length)]).filter((r) => r[2].t !== "0");
        const yuksek = hepsi.filter((x) => x.siddet === 2).length;
        const basliklar = ["Bölüm", "Sosyal sorun bildiren (4.6.2)", "Yüksek şiddetli işaret", ...IKLIM_KATEGORILERI.map((kt) => kt.ad), "Memnuniyet"];
        return {
            html: `${iklimArac()}
                <div class="admin-vurgu-kutu">${liste.length} kişiden <strong>${hepsi.filter((x) => x.sosyalVar).length}</strong> kişi 4.6.2'de bir sosyal sorun yazmış;
                    <strong>${hepsi.filter((x) => x.kategoriler.length).length}</strong> kişinin cevaplarında en az bir iklim işareti, <strong>${yuksek}</strong> kişide yüksek şiddetli
                    (psikolojik taciz / baskı ya da aşağılama) işaret var.</div>
                ${tabloHtml(["Kategori", "Şiddet", "Kişi"], kat, "İşaret yok.")}
                ${altBaslik("Bölüm bazında", "koyu = bölümün büyük kısmı")}${tabloHtml(basliklar, satirlar)}`,
            csv: csvVerisi(basliklar, satirlar)
        };
    }

    function iklimBildirimler(liste) {
        const kod = iklimKodlari(liste);
        const kisiler = liste.map((k) => ({ k, x: iklimIsaretleri(k) })).filter(({ x }) => x.bulgular.length)
            .sort((a, b) => b.x.siddet - a.x.siddet || b.x.kategoriler.length - a.x.kategoriler.length);
        const basliklar = ["Görüşme", "Bölüm", "Şiddet", "Kategoriler", "Memnuniyet", "Beyanlar"];
        const tablo = kisiler.map(({ k, x }) => [kod.kisi(k), alanDegeri(k, "bolum") || "-",
            x.siddet >= 0 ? etiketHucre(SIDDETLER[x.siddet], x.siddet === 2 ? "kirmizi" : x.siddet === 1 ? "" : "yesil") : "-",
            x.kategoriler.map((kt) => kt.ad).join(", ") || "(kategorisiz sosyal sorun)", String(k.cevaplar.memnuniyet ?? "").trim() || "-",
            { t: x.bulgular.map((b) => `${b.kaynak}: ${isimGizle(b.metin)}`).join(" | "),
                h: x.bulgular.map((b) => `<div class="admin-iklim-beyan"><span class="admin-not">${esc(b.kaynak)}</span> ${esc(isimGizle(b.metin))}</div>`).join("") }]);
        return {
            html: `${iklimArac()}
                <p class="admin-not">${kisiler.length} görüşmede işaret var; yüksek şiddetli olanlar önce. Kaynaklar: 4.6.2 sosyal sorunlar, 4.9 açıklamalar, 5.3, 5.4, 5.9, 5.12 ve en zor yanlar.</p>
                ${tabloHtml(basliklar, tablo, "İşaret yok.")}`,
            csv: csvVerisi(basliklar, tablo)
        };
    }

    function iklimAdiGecenler(liste) {
        const kod = iklimKodlari(liste);
        const gecen = new Map();
        liste.forEach((k) => iklimIsaretleri(k).bulgular.forEach((b) => gecenKisiler(b.metin, k.ad).forEach((p) => {
            const x = gecen.get(p.anahtar) || { p, bildirenler: new Map(), kategoriler: new Set(), siddet: -1 };
            x.bildirenler.set(k.id, k);
            b.kategoriler.forEach((kt) => { x.kategoriler.add(kt.ad); x.siddet = Math.max(x.siddet, kt.siddet); });
            gecen.set(p.anahtar, x);
        })));
        const satirlar = [...gecen.values()].sort((a, b) => b.bildirenler.size - a.bildirenler.size || b.siddet - a.siddet);
        const basliklar = ["Adı geçen kişi", "Farklı görüşme sayısı", "En yüksek şiddet", "Kategoriler", "Bildirenlerin bölümleri", "Bildirenler"];
        const tablo = satirlar.map((x, i) => [
            durum.iklimAnonim ? kod.harf(i) : x.p.ad,
            sayiHucresi(x.bildirenler.size),
            x.siddet >= 0 ? etiketHucre(SIDDETLER[x.siddet], x.siddet === 2 ? "kirmizi" : x.siddet === 1 ? "" : "yesil") : "-",
            [...x.kategoriler].join(", ") || "(kategorisiz)",
            [...new Set([...x.bildirenler.values()].map((k) => alanDegeri(k, "bolum") || "-"))].join(", "),
            { t: [...x.bildirenler.values()].map((k) => kod.kisi(k).t).join(", "), h: [...x.bildirenler.values()].map((k) => kod.kisi(k).h).join(", ") }]);
        return {
            html: `${iklimArac()}
                <p class="admin-not">Beyanlarda adı geçen kayıtlı kişiler ve formlarda adı yazılan amirler. Aynı kişinin birden çok farklı görüşmede anılması daha güçlü bir işarettir;
                    tek beyan iddia niteliğindedir. Yazım hatalı adlar ("Serdara" gibi) ya da yalnızca unvanla anılanlar ("vardiya amiri") yakalanamayabilir.</p>
                ${tabloHtml(basliklar, tablo, "Beyanlarda kayıtlı bir kişinin adı geçmiyor.")}`,
            csv: csvVerisi(basliklar, tablo)
        };
    }

    // =====================================================================
    // Olumsuz çalışma koşulları: risk (şiddet x sıklık), ortam koşulları,
    // fiziksel yük, mesai ve nöbet, somut iyileştirme talepleri.
    // =====================================================================
    const RISK_PUAN = { "Yok": 0, "Düşük": 1, "Orta": 2, "Yüksek": 3 };
    const riskSkoru = (siddet, siklik) => (siddet in RISK_PUAN && siklik in RISK_PUAN ? RISK_PUAN[siddet] * RISK_PUAN[siklik] : null);
    const riskSinifi = (skor) => (skor == null ? "-" : skor >= 6 ? "Yüksek" : skor >= 3 ? "Orta" : skor >= 1 ? "Düşük" : "Yok");
    const riskHucre = (skor) => (skor == null ? "-" : etiketHucre(`${riskSinifi(skor)} (${skor})`, skor >= 6 ? "kirmizi" : skor >= 3 ? "" : "yesil"));

    // Fazla mesai -> aylık saat: "Ayda 6-8 saat" = 7, "Hafta 2 kere 4 saat" = 32, "3 ayda 1, 7.5 saat" = 2,5
    function fazlaMesaiSaat(metin) {
        const n = siklikNormal(metin).trim();
        if (!n || anlamsizMi(metin)) return null;
        if (/^(yok|hayir|fazla mesai yok|olmuyor)/.test(n)) return 0;
        const sayi = (t) => parseFloat(String(t).replace(",", "."));
        const saat = n.match(/(\d+(?:[.,]\d+)?)\s*(?:-\s*(\d+(?:[.,]\d+)?))?\s*saat/);
        if (!saat) return null;
        let h = saat[2] ? (sayi(saat[1]) + sayi(saat[2])) / 2 : sayi(saat[1]);
        const haftada = n.match(/hafta(?:da|lik)?\s*(\d+)?\s*(?:kere|kez|,)?/);
        const nAyda = n.match(/(\d+)\s*ayda/);
        if (nAyda) h /= sayi(nAyda[1]);
        else if (haftada && !/ay(da|lik)/.test(n)) h *= 4 * (haftada[1] && haftada[1] !== saat[1] ? sayi(haftada[1]) : 1);
        return h;
    }

    // Nöbet -> ayda kaç gün: "3 ayda 1 pazar" = 0,33; "6 haftada 1" = 0,67
    function nobetGun(metin) {
        const n = siklikNormal(metin).trim();
        if (!n || anlamsizMi(metin)) return null;
        if (/^(yok|hayir|henuz)/.test(n)) return 0;
        const c = siklikAylikCarpan(n, 26);
        return c == null ? null : Math.min(c, 8);
    }

    const KOSUL_KATEGORILERI = [
        ["Kaza ve güvenlik riski", ["kaza", "tehlike", "kayma", "kaygan", "dusme", "kesik", "yaralan", "carp", "onunu gorme"]],
        ["Fiziksel alan ve altyapı", ["alan", "dar ", "depo", "fayans", "zemin", "raf", "ofis kucuk", "kalabalik", "yer yetersiz", "rampa", "demir ayak", "sikisik"]],
        ["Isı, soğuk, nem, havalandırma ve ışık", ["soguk", "sicak", "havalandirma", "isik", "aydinlatma", "nem", "koku", "buz odasi"]],
        ["Gürültü", ["gurultu", "sesi", "ses "]],
        ["Kimyasal maruziyet", ["kimyasal", "klor", "deterjan"]],
        ["Ekipman, KKD ve kıyafet", ["ekipman", "kkd", "eldiven", "kiyafet", "cizme", "bicak", "handlift", "transpalet", "makine", "cihaz", "fotograf makine", "strec", "bant", "sandalye", "bulasik"]],
        ["Ergonomi ve taşıma yükü", ["tasi", "kucak", "kaldir", "ayakta", "ergonomi", "egil", "agir", "palet cek", "omuz", "git gel"]],
        ["Dinlenme, su, yemek ve soyunma", ["mola", "yemek", "su ic", "cay", "soyunma", "dolap", "lavabo", "tuvalet", "icecek", "otomat", "musluk"]],
        ["Çalışma süresi, mesai ve nöbet", ["mesai", "nobet", "pazar", "tatil", "izin kullan", "fazla calis", "sabaha kadar", "yorgun"]]
    ];
    const KOSUL_KAYNAKLARI = [
        ["metin", "faktor_diger_aciklama", "4.6.1 Diğer faktör"], ["metin", "oturma_duzeni", "4.6 Oturma düzeni"], ["metin", "birim_oneriler", "4.7.2 Birim önerileri"],
        ["metin", "aciklama_yararli", "4.9 Açıklamalar"], ["metin", "iyilestirme_engelleri", "5.12 Engeller"], ["metin", "verimlilik_onerileri", "5.10 Öneriler"],
        ["tablo", "yeni_hizmetler", "5.3 Yeni hizmet", ["hizmet", "neden"]], ["tablo", "zor_yanlar", "11. Zor yanlar", ["konu", "neden"]]
    ];
    // Oturma düzeni yalnızca olumsuz cevapsa iyileştirme maddesidir
    const oturmaSorunlu = (m) => {
        const n = siklikNormal(m).trim();
        return /hayir|kolaylastirmiyor|dar|yetersiz|elverisli degil|yok|kalabalik|sikisik/.test(n) && !/^(sikinti yok|evet|iyi|uygun)/.test(n);
    };

    const kosulOnbellek = new WeakMap();
    function kisiKosullari(k) {
        if (kosulOnbellek.has(k)) return kosulOnbellek.get(k);
        const c = k.cevaplar;
        const kaza = riskSkoru(c.risk_kaza_siddet, c.risk_kaza_siklik);
        const meslek = isaretli(c.risk_meslek_var) || c.risk_meslek_siddet ? riskSkoru(c.risk_meslek_siddet, c.risk_meslek_siklik) : null;
        const faktorSoru = SORULAR.find((s) => s.id === "ortam_faktor");
        const faktorler = [...new Set((c.ortam_faktor || []).map((x) => String(x).split(":")[1]).filter((f) => f && f !== "diger"))]
            .map((f) => faktorSoru?.secenekler.find((o) => o.deger === f)?.etiket || f);
        const maddelerListe = [];
        KOSUL_KAYNAKLARI.forEach(([tur, alan, kaynak, sutunlar]) => {
            const parcalar = tur === "metin" ? maddeler(c[alan]) : tabloSatirlari(c, alan, sutunlar[0]).map((r) => sutunlar.map((s) => String(r[s] ?? "").trim()).filter((x) => varMi(x)).join(" — "));
            parcalar.filter((m) => varMi(m) && !YOK_DEGER.test(m) && (alan !== "oturma_duzeni" || oturmaSorunlu(m))).forEach((m) => {
                const n = metinNormal(m);
                const kategoriler = KOSUL_KATEGORILERI.filter(([, kok]) => iceriyor(n, kok).length).map(([ad]) => ad);
                if (!kategoriler.length && alan !== "faktor_diger_aciklama" && alan !== "oturma_duzeni") return;
                const yuksek = kategoriler.includes("Kaza ve güvenlik riski") || (kaza ?? 0) >= 6;
                maddelerListe.push({ kaynak, metin: m, kategoriler: kategoriler.length ? kategoriler : ["Fiziksel alan ve altyapı"], oncelik: yuksek ? 2 : 1 });
            });
        });
        const sonuc = {
            kaza, meslek, trafik: isaretli(c.risk_trafik_var) ? riskSkoru(c.risk_trafik_siddet, c.risk_trafik_siklik) : null,
            faktorler, ortamlar: c.ortamlar || [],
            fiziksel: (() => { const f = sayiyaCevir(c.caba_fiziksel_yuzde); return Number.isNaN(f) ? null : f; })(),
            mesai: fazlaMesaiSaat(c.fazla_mesai), nobet: nobetGun(c.nobet), altiGun: String(c.haftalik_gun ?? "").trim() === "6",
            maddeler: maddelerListe
        };
        kosulOnbellek.set(k, sonuc);
        return sonuc;
    }

    const ort = (dizi) => { const d = dizi.filter((x) => x != null && !Number.isNaN(x)); return d.length ? d.reduce((a, b) => a + b, 0) / d.length : null; };
    const ondalik = (n, basamak = 1) => (n == null ? { t: "", h: "-", s: "admin-sayi" } : { t: n.toFixed(basamak), h: n.toFixed(basamak).replace(".", ","), s: "admin-sayi" });

    function kosulOzet(liste) {
        const basliklar = ["Bölüm", "Kişi", "En yüksek iş kazası riski", "Meslek hastalığı riski yüksek", "Başlıca ortam koşulları", "Fiziksel efor (ort. %)", "Fazla mesai (saat/ay)",
            "Nöbet (gün/ay)", "Memnuniyet", "İklim işareti olan", "İyileştirme maddesi"];
        const tablo = bolumGruplari(liste).map(([b, ks]) => {
            const x = ks.map(kisiKosullari);
            const enYuksek = Math.max(-1, ...x.map((y) => y.kaza ?? -1));
            const fak = new Map();
            x.forEach((y) => y.faktorler.forEach((f) => fak.set(f, (fak.get(f) || 0) + 1)));
            return [`${b}`, sayiHucresi(ks.length), enYuksek >= 0 ? riskHucre(enYuksek) : "-", sayiHucresi(x.filter((y) => (y.meslek ?? 0) >= 6).length),
                [...fak.entries()].sort((a, c) => c[1] - a[1]).slice(0, 3).map(([f, n]) => `${f} %${Math.round((n / ks.length) * 100)}`).join(", ") || "-",
                ondalik(ort(x.map((y) => y.fiziksel)), 0), ondalik(ort(x.map((y) => y.mesai))), ondalik(ort(x.map((y) => y.nobet)), 2),
                ondalik(ort(ks.map((k) => parseFloat(k.cevaplar.memnuniyet)))), sayiHucresi(ks.filter((k) => iklimIsaretleri(k).kategoriler.length).length),
                sayiHucresi(x.reduce((t, y) => t + y.maddeler.length, 0))];
        });
        const hepsi = liste.map(kisiKosullari);
        return {
            html: `<div class="admin-vurgu-kutu">${liste.length} kişiden <strong>${hepsi.filter((y) => (y.kaza ?? 0) >= 6).length}</strong> kişide iş kazası, <strong>${hepsi.filter((y) => (y.meslek ?? 0) >= 6).length}</strong>
                    kişide meslek hastalığı riski yüksek (şiddet × sıklık ≥ 6). En sık ortam koşulları: ${(() => {
                        const m = new Map(); hepsi.forEach((y) => y.faktorler.forEach((f) => m.set(f, (m.get(f) || 0) + 1)));
                        return [...m.entries()].sort((a, b) => b[1] - a[1]).slice(0, 4).map(([f, n]) => `${esc(f)} (${n})`).join(", ");
                    })()}. Ortalama fazla mesai ayda ${(ort(hepsi.map((y) => y.mesai)) ?? 0).toFixed(1).replace(".", ",")} saat.</div>
                <p class="admin-not">Risk skoru = şiddet × sıklık (Düşük 1, Orta 2, Yüksek 3): 6–9 yüksek, 3–4 orta.
                    İklim işaretleri Çalışma İklimi sekmesindendir. Fazla mesai ve nöbet serbest metinden okunur; okunamayan cevaplar ortalamaya girmez.</p>
                ${tabloHtml(basliklar, tablo)}`,
            csv: csvVerisi(basliklar, tablo)
        };
    }

    function kosulRiskMatrisi(liste) {
        const seviye = ["Yüksek", "Orta", "Düşük"];
        const matris = (siddetAlan, siklikAlan, filtre = () => true) => seviye.map((sd) => [sd, ...[...seviye].reverse().map((sk) => {
            const n = liste.filter((k) => filtre(k) && k.cevaplar[siddetAlan] === sd && k.cevaplar[siklikAlan] === sk).length;
            const skor = RISK_PUAN[sd] * RISK_PUAN[sk];
            return { t: String(n), h: n ? String(n) : "-", s: "admin-sayi", st: n ? `background: rgba(37, 99, 235, ${(0.08 + (skor / 9) * 0.5).toFixed(2)})` : "" };
        })]);
        const bas = ["Şiddet / Sıklık", "Düşük", "Orta", "Yüksek"];
        const yuksek = liste.map((k) => ({ k, x: kisiKosullari(k) })).filter(({ x }) => (x.kaza ?? 0) >= 6 || (x.meslek ?? 0) >= 6)
            .sort((a, b) => Math.max(b.x.kaza ?? 0, b.x.meslek ?? 0) - Math.max(a.x.kaza ?? 0, a.x.meslek ?? 0));
        const basliklar = ["Kişi", "Ünvan", "Bölüm", "İş kazası", "Meslek hastalığı", "Ortam koşulları", "Fiziksel efor"];
        const tablo = yuksek.map(({ k, x }) => [kisiHucre(k), alanDegeri(k, "unvan_pozisyon") || "-", alanDegeri(k, "bolum") || "-", riskHucre(x.kaza), riskHucre(x.meslek),
            x.faktorler.join(", ") || "-", x.fiziksel == null ? "-" : `%${x.fiziksel}`]);
        return {
            html: `<div class="admin-iki-sutun">
                    <div>${altBaslik("İş kazası riski", "kişi sayısı")}${tabloHtml(bas, matris("risk_kaza_siddet", "risk_kaza_siklik"))}</div>
                    <div>${altBaslik("Meslek hastalığı riski", "riski var diyenler")}${tabloHtml(bas, matris("risk_meslek_siddet", "risk_meslek_siklik", (k) => isaretli(k.cevaplar.risk_meslek_var) || !!k.cevaplar.risk_meslek_siddet))}</div>
                </div>
                <p class="admin-not">Koyu hücreler yüksek risk bölgesidir (şiddet × sıklık). Değerlendirme çalışanın beyanıdır; İSG uzmanının risk değerlendirmesiyle karşılaştırılmalıdır.</p>
                ${altBaslik("Yüksek riskli çalışanlar", `${yuksek.length} kişi`)}${tabloHtml(basliklar, tablo, "Yüksek riskli çalışan yok.")}`,
            csv: csvVerisi(basliklar, tablo)
        };
    }

    function kosulOrtam(liste) {
        const ortamSoru = SORULAR.find((s) => s.id === "ortamlar");
        const faktorSoru = SORULAR.find((s) => s.id === "ortam_faktor");
        const ortamlar = (ortamSoru?.secenekler || []).filter((o) => liste.some((k) => (k.cevaplar.ortamlar || []).includes(o.deger)));
        const faktorler = (faktorSoru?.secenekler || []).filter((f) => f.deger !== "diger");
        const matris = faktorler.map((f) => [f.etiket, ...ortamlar.map((o) => {
            const n = liste.filter((k) => (k.cevaplar.ortam_faktor || []).includes(`${o.deger}:${f.deger}`)).length;
            const toplam = liste.filter((k) => (k.cevaplar.ortamlar || []).includes(o.deger)).length;
            return { ...isiHucre(n && toplam ? (n / toplam) * 100 : null), t: String(n), h: n ? `${n}/${toplam}` : "-" };
        })]).filter((r) => r.slice(1).some((h) => h.t !== "0"));
        const bolum = bolumGruplari(liste).map(([b, ks]) => [`${b} (${ks.length})`, ...faktorler.map((f) => {
            const n = ks.filter((k) => kisiKosullari(k).faktorler.includes(f.etiket)).length;
            return { ...isiHucre(n ? (n / ks.length) * 100 : null), t: String(n), h: n ? String(n) : "-" };
        })]);
        const aciklamalar = liste.flatMap((k) => [["faktor_diger_aciklama", "Diğer faktör"], ["ortam_diger_aciklama", "Diğer ortam"], ["oturma_duzeni", "Oturma düzeni"]]
            .map(([alan, ad]) => ({ k, ad, metin: String(k.cevaplar[alan] ?? "").trim() }))
            .filter((x) => varMi(x.metin) && !YOK_DEGER.test(x.metin) && (x.ad !== "Oturma düzeni" || oturmaSorunlu(x.metin))));
        const basliklar = ["Faktör", ...ortamlar.map((o) => o.etiket)];
        return {
            html: `<p class="admin-not">Hücre: o ortamda çalışıp faktörü işaretleyen / o ortamda çalışan kişi. Koyu = ortamdakilerin büyük kısmı.</p>
                ${tabloHtml(basliklar, matris)}
                ${altBaslik("Bölüm ve faktör", "faktörü işaretleyen kişi; koyu = bölümün büyük kısmı")}${tabloHtml(["Bölüm", ...faktorler.map((f) => f.etiket)], bolum)}
                ${altBaslik("Açıklamalar ve oturma düzeni sorunları")}
                ${tabloHtml(["Kişi", "Bölüm", "Konu", "Açıklama"], aciklamalar.map((x) => [kisiHucre(x.k), alanDegeri(x.k, "bolum") || "-", x.ad, x.metin]), "Açıklama yok.")}`,
            csv: csvVerisi(basliklar, matris)
        };
    }

    function kosulSure(liste) {
        const satirlar = siraliKisiler(liste).map((k) => ({ k, x: kisiKosullari(k) }));
        const basliklar = ["Kişi", "Ünvan", "Bölüm", "Haftalık gün", "Fazla mesai (cevap)", "Fazla mesai (saat/ay)", "Nöbet (cevap)", "Nöbet (gün/ay)", "Fiziksel efor", "Uyarı"];
        const tablo = satirlar.map(({ k, x }) => {
            const uyari = [];
            if ((x.mesai ?? 0) >= 20) uyari.push("fazla mesai yüksek");
            if (x.altiGun && (x.nobet ?? 0) >= 1) uyari.push("6 gün + ayda 1+ nöbet");
            if ((x.fiziksel ?? 0) >= 70 && (x.kaza ?? 0) >= 4) uyari.push("yüksek fiziksel efor ve kaza riski");
            return [kisiHucre(k), alanDegeri(k, "unvan_pozisyon") || "-", alanDegeri(k, "bolum") || "-", String(k.cevaplar.haftalik_gun ?? "").trim() || "-",
                metinKisalt(String(k.cevaplar.fazla_mesai ?? "").trim() || "-", 40), ondalik(x.mesai), metinKisalt(String(k.cevaplar.nobet ?? "").trim() || "-", 40), ondalik(x.nobet, 2),
                x.fiziksel == null ? "-" : `%${x.fiziksel}`,
                uyari.length ? { t: uyari.join(", "), h: uyari.map((u) => etiketHucre(u, "kirmizi").h).join(" ") } : "-"];
        }).sort((a, b) => (b[9] === "-" ? 0 : 1) - (a[9] === "-" ? 0 : 1));
        const mesaiOkunamayan = satirlar.filter(({ k, x }) => varMi(k.cevaplar.fazla_mesai) && x.mesai == null).length;
        return {
            html: `<p class="admin-not">Fazla mesai aylık saate ("Hafta 2 kere 4 saat" = 32, "3 ayda 1, 7,5 saat" = 2,5), nöbet aylık güne ("3 ayda 1" = 0,33) çevrilir.
                    ${mesaiOkunamayan ? `${mesaiOkunamayan} fazla mesai cevabı sayıya çevrilemedi ("Resmi tatil mesaileri" gibi).` : ""} Uyarı: ayda 20+ saat fazla mesai, 6 günlük haftaya ek nöbet,
                    %70+ fiziksel efor ile orta-yüksek kaza riski.</p>
                ${tabloHtml(basliklar, tablo)}`,
            csv: csvVerisi(basliklar, tablo)
        };
    }

    function kosulIyilestirme(liste) {
        const satirlar = liste.flatMap((k) => kisiKosullari(k).maddeler.map((m) => ({ k, ...m })))
            .sort((a, b) => b.oncelik - a.oncelik || karsilastir(a.kategoriler[0], b.kategoriler[0]));
        const kat = new Map();
        satirlar.forEach((s) => s.kategoriler.forEach((c) => {
            const x = kat.get(c) || { n: 0, yuksek: 0, kisiler: new Set(), bolumler: new Set() };
            x.n++;
            if (s.oncelik === 2) x.yuksek++;
            x.kisiler.add(s.k.id);
            x.bolumler.add(alanDegeri(s.k, "bolum") || "-");
            kat.set(c, x);
        }));
        const basliklar = ["Öncelik", "Kategori", "Kişi", "Bölüm", "Kaynak", "Talep / sorun"];
        const tablo = satirlar.map((s) => [oncelikHucre(s.oncelik), s.kategoriler.join(", "), kisiHucre(s.k), alanDegeri(s.k, "bolum") || "-", s.kaynak, s.metin]);
        return {
            html: `<p class="admin-not">Açık uçlu cevaplardaki fiziksel çalışma koşuluyla ilgili talep ve sorunlar (ücret ve yönetim konuları hariç). Kaza riski içeren ya da iş kazası riski yüksek
                    kişiden gelen maddeler yüksek önceliklidir. CSV, aksiyon planı için kullanılabilir.</p>
                ${tabloHtml(["Kategori", "Madde", "Yüksek öncelikli", "Kişi", "Bölümler"], [...kat.entries()].sort((a, b) => b[1].yuksek - a[1].yuksek || b[1].n - a[1].n).map(([c, x]) =>
                    [c, sayiHucresi(x.n), sayiHucresi(x.yuksek), sayiHucresi(x.kisiler.size), [...x.bolumler].join(", ")]), "Madde yok.")}
                ${altBaslik("Tüm maddeler", `${satirlar.length} madde`)}${tabloHtml(basliklar, tablo, "Madde yok.")}`,
            csv: csvVerisi(basliklar, tablo)
        };
    }

    // =====================================================================
    // Yönetim raporu: tüm analizlerin kişi adı içermeyen özeti (filtrelere uyar).
    // Word (.doc) ya da yazdır / PDF olarak alınır.
    // =====================================================================
    // Rapor tablosu: hücre metin, sayı ya da { h } (hazır HTML, ör. çubuk) olabilir
    const rTablo = (basliklar, satirlar, bos = "Veri yok.") => (satirlar.length
        ? `<table class="admin-tanim-tablo"><thead><tr>${basliklar.map((b) => `<th>${esc(b)}</th>`).join("")}</tr></thead>
            <tbody>${satirlar.map((s) => `<tr>${s.map((h, i) => (h && typeof h === "object"
                ? `<td>${h.h}</td>`
                : `<td${i && typeof h === "number" ? ' class="admin-sayi"' : ""}>${esc(h)}</td>`)).join("")}</tr>`).join("")}</tbody></table>`
        : `<p class="admin-not">${esc(bos)}</p>`);
    // Word'de de görünen yatay çubuk (iç tablo, satır içi stil)
    const rCubuk = (oran, metin = "") => ({
        h: `<table style="width:100%;border:none;border-collapse:collapse;margin:0"><tr>
            <td style="width:${Math.max(1, Math.min(100, Math.round(oran * 100)))}%;background:#93b4f8;border:none;padding:0;height:10px;font-size:1pt">&nbsp;</td>
            <td style="border:none;padding:0 0 0 4pt;white-space:nowrap">${esc(metin)}</td></tr></table>`
    });
    const yuzde = (a, b) => (b ? `%${Math.round((a / b) * 100)}` : "-");
    const virgul = (n, b = 1) => (n == null || Number.isNaN(n) ? "-" : n.toFixed(b).replace(".", ","));
    // Rol belgeleri (görev tanımı F-04, değerleme dosyası) kişiye değil role yazılır: metinlerde geçen kayıtlı adlar maskelenir
    const rolMetni = (metin) => {
        const eski = durum.iklimAnonim;
        durum.iklimAnonim = true;
        const sonuc = isimGizle(metin);
        durum.iklimAnonim = eski;
        return sonuc;
    };
    // Yönetim raporu ve sunum yalnız direktöre gider: kişi adları maskelenmez
    const raporGizli = (metin) => String(metin ?? "");

    function raporVerisi(liste) {
        const n = liste.length;
        const say = (fn) => liste.filter(fn).length;
        const bolumler = bolumGruplari(liste);
        const anaBolumler = anaBolumGruplari(liste);
        const birim = kisiBirimleri(liste);
        const altSayisi = new Set(liste.map((k) => birim.get(k.id).alt).filter(Boolean)).size;
        const kapsam = `${anaBolumler.length} bölüm${altSayisi ? `, ${altSayisi} alt bölüm` : ""}`;
        const tarihler = liste.map((k) => k.form_tarihi).filter(Boolean).sort();
        // Kadro ve memnuniyet
        const memnuniyet = ort(liste.map((k) => parseFloat(k.cevaplar.memnuniyet)));
        const sikinti = say((k) => evetHayir(k.cevaplar.personel_sikintisi) === "Evet");
        const yetersiz = say((k) => yeterlilik(k.cevaplar.eleman_yeterli_mi) === "Yetersiz");
        const devamsiz = say((k) => iceriyor(metinNormal(`${k.cevaplar.eleman_yeterli_mi || ""} ${k.cevaplar.personel_sikintisi || ""} ${k.cevaplar.iyilestirme_engelleri || ""}`), ["devamsiz", "gelmeyen", "izinli", "raporlu"]).length > 0);
        const orgIsteyen = say((k) => evetHayir(k.cevaplar.org_degisikligi) === "Evet");
        const devret = liste.reduce((t, k) => t + tabloSatirlari(k.cevaplar, "yapilmamasi", "is").filter((r) => !YOK_DEGER.test(String(r.is).trim())).length, 0);
        // İş yükü
        const yukler = liste.map(isYuku).filter((y) => y.hesaplanan);
        const asiri = yukler.filter((y) => y.oran > 1.5).length;
        const dusuk = yukler.filter((y) => y.oran < 0.6).length;
        const otomasyonSaat = gorevSatirlari(liste).filter((s) => iceriyor(metinNormal(s.metin), OTOMASYON_KOKLERI).length >= 2).reduce((t, s) => t + (s.aylik || 0), 0) / 60;
        const yedekRisk = say((k) => {
            const c = k.cevaplar;
            const yedek = (Array.isArray(c.vekalet_eden) ? c.vekalet_eden : []).some((s) => String(s).trim() && !YOK_DEGER.test(String(s).trim()));
            const bagli = (sayiyaCevir(c.dogrudan_sayi) || 0) + (sayiyaCevir(c.dolayli_sayi) || 0);
            return !yedek && ((c.gorevler || []).filter((g) => g.sa === "S").length >= 5 || bagli > 0 || sayiyaCevir(c.ayni_unvan_sayisi) === 0);
        });
        // Eğitim
        const egitim = new Map();
        liste.forEach((k) => egitimIhtiyaclari(k).filter((x) => x.konu !== TEMEL_ISG).forEach((x) => {
            const m = egitim.get(x.konu) || { konu: x.konu, tur: x.tur, kisi: 0, yuksek: 0 };
            m.kisi++;
            if (x.oncelik === 2) m.yuksek++;
            egitim.set(x.konu, m);
        }));
        const egitimListe = [...egitim.values()].sort((a, b) => b.yuksek - a.yuksek || b.kisi - a.kisi);
        // Performans
        const olculmuyor = say((k) => String(k.cevaplar.performans_olcum ?? "").trim() === "Hayır");
        const gostergeYazan = say((k) => beyanGostergeleri(k.cevaplar).length > 0);
        // Koşullar
        const kosul = liste.map(kisiKosullari);
        const kazaYuksek = kosul.filter((x) => (x.kaza ?? 0) >= 6).length;
        const meslekYuksek = kosul.filter((x) => (x.meslek ?? 0) >= 6).length;
        const faktor = new Map();
        kosul.forEach((x) => x.faktorler.forEach((f) => faktor.set(f, (faktor.get(f) || 0) + 1)));
        const iyilestirme = new Map();
        kosul.forEach((x) => x.maddeler.forEach((m) => m.kategoriler.forEach((c) => iyilestirme.set(c, (iyilestirme.get(c) || 0) + 1))));
        // İklim
        const iklim = liste.map(iklimIsaretleri);
        const iklimYuksek = iklim.filter((x) => x.siddet === 2).length;
        const iklimKat = IKLIM_KATEGORILERI.map((kt) => [kt.ad, iklim.filter((x) => x.kategoriler.includes(kt)).length]).filter(([, s]) => s);
        // Öneri (5.10, 5.11) ve engel (5.12) temaları ayrı sayılır: temadan söz eden kişi sayısı
        const temaSay = (alanlar) => {
            const m = new Map();
            liste.forEach((k) => new Set(alanlar.flatMap((a) => maddeler(k.cevaplar[a]).flatMap(temalariBul))).forEach((t) => m.set(t, (m.get(t) || 0) + 1)));
            return [...m.entries()].sort((a, b) => b[1] - a[1]);
        };
        const oneriListe = temaSay(["verimlilik_onerileri", "performans_artirma"]);
        const engelListe = temaSay(["iyilestirme_engelleri"]);
        // Veri kalitesi
        const taslak = say((k) => k.durum !== "tamamlandi");
        const gorusmeciYok = say((k) => bosMu(k.cevaplar.gorusmeci));
        const gorevsiz = say((k) => !(k.cevaplar.gorevler || []).length);
        return {
            n, bolumler, anaBolumler, birim, altSayisi, kapsam, tarihler, memnuniyet, sikinti, yetersiz, devamsiz, orgIsteyen, devret, yukler, asiri, dusuk, otomasyonSaat, yedekRisk,
            egitimListe, olculmuyor, gostergeYazan, kosul, kazaYuksek, meslekYuksek, faktor, iyilestirme, iklim, iklimYuksek, iklimKat, oneriListe, engelListe,
            taslak, gorusmeciYok, gorevsiz, dusukMemnun: say((k) => ["1", "2"].includes(String(k.cevaplar.memnuniyet)))
        };
    }

    function raporAksiyonlari(v) {
        const a = [];
        const ekle = (oncelik, alan, aksiyon, sorumlu) => a.push([oncelik, alan, aksiyon, sorumlu]);
        if (v.kazaYuksek || v.meslekYuksek) ekle("Yüksek", "İş sağlığı ve güvenliği", `${v.kazaYuksek} çalışan iş kazası, ${v.meslekYuksek} çalışan meslek hastalığı riskini yüksek değerlendiriyor; bu görevler için İSG risk değerlendirmesi ve KKD kontrolü yapılmalı.`, "İSG uzmanı");
        if (v.iklimYuksek) ekle("Yüksek", "Çalışma iklimi", `${v.iklimYuksek} görüşmede psikolojik taciz / aşağılama işareti var; gizlilik içinde, ilgili taraflar dinlenerek incelenmeli.`, "İK / etik kurul");
        if (v.sikinti / v.n >= 0.3) ekle("Yüksek", "Kadro ve iş gücü", `${v.sikinti} kişi personel sıkıntısı, ${v.devamsiz} kişi devamsızlık / izin kaynaklı aksama belirtiyor; bölüm bazında iş gücü planı ve devamsızlık takibi yapılmalı.`, "İK, üretim yönetimi");
        if (v.olculmuyor / v.n >= 0.5) ekle("Orta", "Performans", `${v.olculmuyor} kişi performansın ölçülmediğini söylüyor; Performans sekmesindeki kademe bazlı gösterge taslakları birim yöneticileriyle kesinleştirilmeli.`, "İK, birim yöneticileri");
        if (v.devret) ekle("Orta", "Görev netliği", `${v.devret} iş, yapan kişi tarafından başka bir kadroya ait görülüyor; sahipliği karara bağlanıp görev tanımlarına yansıtılmalı.`, "Birim yöneticileri, İK");
        if (v.yedekRisk) ekle("Orta", "Yedeklilik", `${v.yedekRisk} pozisyonda vekâlet eden yok ve iş kritik (çok sayıda sürekli görev, bağlı personel ya da tek kişi); çapraz eğitimle yedek yetiştirilmeli.`, "Birim yöneticileri");
        const egitimYuksek = v.egitimListe.filter((e) => e.yuksek).slice(0, 3);
        if (egitimYuksek.length) ekle("Orta", "Eğitim", `Öncelikli eğitim konuları: ${egitimYuksek.map((e) => `${e.konu} (${e.kisi} kişi)`).join(", ")}.`, "İK, İSG");
        const iyiTop = [...v.iyilestirme.entries()].sort((a, b) => b[1] - a[1])[0];
        if (iyiTop) ekle("Orta", "Çalışma ortamı", `En sık iyileştirme talebi "${iyiTop[0]}" (${iyiTop[1]} madde); Çalışma Koşulları sekmesindeki listeden bölüm bazında plan yapılmalı.`, "Bölüm yöneticileri, teknik / idari işler");
        const ucret = v.oneriListe.find(([t]) => t.startsWith("Ücret"));
        if (ucret && ucret[1] / v.n >= 0.25) ekle("Orta", "Ücret ve yan haklar", `${ucret[1]} kişi ücret, prim ya da yan hak önerisinde bulunuyor; prim / ödül sistemi ve yan haklar değerlendirilmeli.`, "Üst yönetim, İK");
        if (v.orgIsteyen) ekle("Orta", "Organizasyon", `${v.orgIsteyen} kişi organizasyon şemasında değişiklik öneriyor (İşin Analizi > Organizasyon); öneriler yönetimle değerlendirilmeli.`, "Üst yönetim");
        if (v.otomasyonSaat >= 20) ekle("Düşük", "Verimlilik", `Ayda yaklaşık ${dk(v.otomasyonSaat)} saat tekrarlayan veri, evrak ve iletim işi var; sistem entegrasyonu ve form otomasyonu için değerlendirilmeli.`, "Bilgi işlem, ilgili birimler");
        return a;
    }

    // Raporun ek bölümleri için veriler: süreç, riskler, görev profili, organizasyon, bölüm önceliği
    function raporEkVerisi(liste, v) {
        // Birimler arası belge akışları (gelen / giden belgeler; süre x aylık sıklık)
        const birim = birimSozlugu();
        const akis = new Map();
        liste.forEach((k) => {
            const c = k.cevaplar, gun = aylikGunu(k);
            const kendi = birim.anahtar(grupDegeri(k, "departman"));
            const ekle = (kaynak, hedef, r) => {
                if (!kaynak || !hedef || kaynak === hedef || !varMi(r.belge)) return;
                const a = akis.get(`${kaynak}→${hedef}`) || { kaynak, hedef, belge: new Set(), aylik: 0 };
                a.belge.add(String(r.belge).trim());
                const dakika = sureDakika(r.sure) * aylikKez(r.siklik, gun);
                if (Number.isFinite(dakika)) a.aylik += dakika;
                akis.set(`${kaynak}→${hedef}`, a);
            };
            (c.gelen_belgeler || []).forEach((r) => ekle(birim.anahtar(r.bolum), kendi, r));
            (c.giden_belgeler || []).forEach((r) => ekle(kendi, birim.anahtar(r.yer_amac), r));
        });
        const akislar = [...akis.values()].sort((a, b) => b.aylik - a.aylik || b.belge.size - a.belge.size)
            .map((a) => ({ kaynak: raporGizli(birim.ad(a.kaynak)), hedef: raporGizli(birim.ad(a.hedef)), belge: a.belge.size, saat: a.aylik / 60 }))
            .slice(0, 10);
        const kontrolsuz = liste.reduce((t, k) => t + (k.cevaplar.kontrol_tablosu || []).filter((r) => (varMi(r.is) || varMi(r.amac))
            && !["kontrol", "paraf", "imza", "makam"].some((s) => (Array.isArray(r[s]) ? r[s].length : varMi(r[s])))).length, 0);
        const tekrarlar = gorevGruplari(gorevSatirlari(liste), true).filter((g) => g.kisiler.length >= 2)
            .map((g) => ({ metin: raporGizli(metinKisalt(g.metin, 80)), kisi: g.kisiler.length, bolum: new Set(g.kisiler.map((k) => alanDegeri(k, "bolum") || "-")).size }))
            .sort((a, b) => b.kisi - a.kisi);

        // Görev profili: departman bazında zamanın kategorilere dağılımı
        const profil = zamanProfili;
        const departmanlar = new Map();
        liste.forEach((k) => { const d = alanDegeri(k, "departman") || "(departman yok)"; if (!departmanlar.has(d)) departmanlar.set(d, []); departmanlar.get(d).push(k); });
        const gorevProfili = [...departmanlar.entries()].sort((a, b) => b[1].length - a[1].length).map(([d, ks]) => ({ d, n: ks.length, p: profil(ks) }));

        // Hata ve kontrol boşlukları
        const hatalar = liste.flatMap(hataIhtiyaclari);
        const hataKonu = new Map();
        hatalar.forEach((h) => hataKonu.set(h.konu, (hataKonu.get(h.konu) || 0) + 1));

        // Kritik ve yedeksiz pozisyonlar (ünvan bazında)
        const kritik = new Map();
        liste.forEach((k) => {
            const c = k.cevaplar;
            const yedek = (Array.isArray(c.vekalet_eden) ? c.vekalet_eden : []).some((s) => String(s).trim() && !YOK_DEGER.test(String(s).trim()));
            if (yedek) return;
            const bagli = (sayiyaCevir(c.dogrudan_sayi) || 0) + (sayiyaCevir(c.dolayli_sayi) || 0);
            const surekli = (c.gorevler || []).filter((g) => g.sa === "S").length;
            const neden = [surekli >= 5 ? "çok sayıda sürekli görev" : "", bagli > 0 ? "bağlı personel" : "", sayiyaCevir(c.ayni_unvan_sayisi) === 0 ? "aynı ünvanda tek kişi" : ""].filter(Boolean);
            if (!neden.length) return;
            const u = alanDegeri(k, "unvan_pozisyon") || "(ünvan yok)";
            const x = kritik.get(u) || { u, kisi: 0, nedenler: new Set() };
            x.kisi++;
            neden.forEach((n) => x.nedenler.add(n));
            kritik.set(u, x);
        });

        // Yetki uyumu
        const yetkiIsteyen = liste.filter((k) => varMi(k.cevaplar.gereken_yetkiler) && !anlamsizMi(k.cevaplar.gereken_yetkiler));
        const yetkiTema = temaSikligi(yetkiIsteyen.map((k) => ({ k, metin: `${k.cevaplar.gereken_yetkiler} ${k.cevaplar.yapilamayan_isler || ""}` })), 8);

        // Organizasyon yapısı ve kayıt tutarlılığı
        const { birimler, bilgi } = etkinYapi();
        const orgDepartmanlar = yapiDepartmanlari(birimler, bilgi);
        const orgAgac = orgDepartmanlar.map((d) => ({ d, altlar: [...birimler.values()].filter((x) => bilgi(x.ad).tur === "bolum" && birimKey(bilgi(x.ad).ust) === birimKey(d)).map((x) => x.ad) }));
        const orgKontrol = liste.map((k) => birimKontrolu(k, bilgi, birimler));

        // Memnuniyet dağılımı
        const memnuniyet = ["1", "2", "3", "4", "5"].map((p) => [p, liste.filter((k) => String(k.cevaplar.memnuniyet ?? "").trim() === p).length]);

        // Öncelikli bölümler: beş göstergenin ortalaması (0-100)
        const oncelik = v.bolumler.map(([b, ks]) => {
            const n = ks.length;
            const kos = ks.map(kisiKosullari);
            const mem = ort(ks.map((k) => parseFloat(k.cevaplar.memnuniyet)));
            const bilesen = {
                sikinti: ks.filter((k) => evetHayir(k.cevaplar.personel_sikintisi) === "Evet").length / n,
                risk: kos.filter((x) => (x.kaza ?? 0) >= 6 || (x.meslek ?? 0) >= 6).length / n,
                iklim: ks.filter((k) => iklimIsaretleri(k).kategoriler.length).length / n,
                memnuniyet: mem == null ? 0 : Math.max(0, (5 - mem) / 4),
                talep: Math.min(1, kos.reduce((t, x) => t + x.maddeler.length, 0) / n / 5)
            };
            const skor = (Object.values(bilesen).reduce((t, x) => t + x, 0) / 5) * 100;
            return { b, n, bilesen, skor, mem };
        }).sort((a, b) => b.skor - a.skor);

        return { akislar, kontrolsuz, tekrarlar, gorevProfili, hatalar, hataKonu, kritik: [...kritik.values()].sort((a, b) => b.kisi - a.kisi || karsilastir(a.u, b.u)),
            yetkiIsteyen, yetkiTema, orgAgac, orgKontrol, memnuniyet, oncelik, profil };
    }

    // Raporun ortak hesapları: Word / PDF raporu ve PowerPoint sunumu aynı veriyi kullanır
    function raporOzeti(liste) {
        const v = raporVerisi(liste);
        const e = raporEkVerisi(liste, v);
        const nt = gorevNetligi(liste);
        const ss = sosyalSorunlar(liste);
        const filtre = FILTRE_ALANLARI.filter((f) => durum.filtre[f.id]).map((f) => `${f.ad}: ${durum.filtre[f.id]}`);
        const tarih = v.tarihler.length ? `${tarihFormatlaTR(v.tarihler[0])} – ${tarihFormatlaTR(v.tarihler[v.tarihler.length - 1])}` : "-";
        const yuzdeMetin = (o) => `%${Math.round(o * 100)}`;
        const enCokKategori = e.gorevProfili.length ? e.profil(liste).filter((x) => x.ad !== DIGER_KATEGORI.ad && x.oran > 0).slice(0, 2) : [];
        const siralanan = e.oncelik;
        const kucukBolum = [];
        const oz = [
            `${v.n} çalışanla görüşüldü (${v.kapsam}); ortalama iş memnuniyeti ${virgul(v.memnuniyet)} / 5, ${v.dusukMemnun} kişi memnuniyetini 1-2 olarak değerlendiriyor.`,
            `${v.sikinti} kişi (${yuzde(v.sikinti, v.n)}) personel sıkıntısı, ${v.yetersiz} kişi eleman yetersizliği, ${v.devamsiz} kişi devamsızlık / izin kaynaklı aksama belirtiyor.`,
            siralanan.length ? `En çok müdahale gerektiren bölümler, öncelik puanına göre: ${siralanan.slice(0, 3).map((o) => `${o.b} (${Math.round(o.skor)} / 100)`).join(", ")}. Öncelik puanı: personel sıkıntısı belirtenlerin, İSG riskini yüksek görenlerin ve iklim işareti olanların oranı, memnuniyet düşüklüğü ((5 − ortalama) / 4) ve kişi başı iyileştirme talebinin (madde / 5, en çok 1) ortalaması × 100.` : "",
            enCokKategori.length ? `Çalışma zamanının en büyük kısmı ${enCokKategori.map((x) => `${x.ad.toLocaleLowerCase("tr-TR")} (${yuzdeMetin(x.oran)})`).join(" ve ")} işlerine gidiyor.` : "",
            `${v.kazaYuksek} çalışan iş kazası, ${v.meslekYuksek} çalışan meslek hastalığı riskini yüksek görüyor; en sık ortam koşulları ${[...v.faktor.entries()].sort((a, b) => b[1] - a[1]).slice(0, 3).map(([f, s]) => `${f.toLocaleLowerCase("tr-TR")} (${s})`).join(", ") || "-"}.`,
            `${v.olculmuyor} kişi (${yuzde(v.olculmuyor, v.n)}) performansının ölçülmediğini söylüyor; yalnızca ${v.gostergeYazan} kişi bir performans göstergesi tanımlayabildi.`,
            `${e.hatalar.length} olası hatanın ${e.hatalar.filter((h) => h.neden.includes("kurum dışına")).length} tanesi kurum dışına yansıyabiliyor, ${e.hatalar.filter((h) => h.neden.includes("yalnızca kendisi")).length} tanesini yalnızca çalışanın kendisi fark edebiliyor.`,
            ss.kayitlar.length ? `${ss.kayitlar.length} kişi 4.6.2'de sosyal sorun yazdı; en sık konular ${ss.konu.slice(0, 3).map(([a, n]) => `${a.toLocaleLowerCase("tr-TR")} (${n})`).join(", ")}; ${v.iklimYuksek} görüşmede psikolojik taciz ya da aşağılama işareti var.` : `${v.iklimYuksek} görüşmede psikolojik taciz ya da aşağılama işareti var.`,
            `${v.yedekRisk} pozisyonda vekâlet eden yok ve iş kritik; ${v.devret} iş başka bir kadroya ait görülüyor; ${e.yetkiIsteyen.length} kişi ek yetki ihtiyacı belirtiyor.`,
            nt.isler.length ? `${nt.isler.length} iş birden fazla bölümde yürütülüyor (${nt.tartismali.length === nt.isler.length ? "tamamında" : `${nt.tartismali.length} tanesinde`} yapanlardan en az biri işi kendi tanımı dışında görüyor); ${nt.harici.length} kişi iş tanımı dışında iş yaptığını, ${nt.talimat.length} kişi amiri dışında en az 3 kişiden talimat aldığını belirtiyor.` : "",
            v.oneriListe.length ? `Çalışanların en sık öneri temaları (5.10–5.11): ${v.oneriListe.slice(0, 3).map(([t, s]) => `${t.toLocaleLowerCase("tr-TR")} (${s} kişi)`).join(", ")}.` : "",
            v.engelListe.length ? `İyileştirmenin önündeki en sık engeller (5.12): ${v.engelListe.slice(0, 3).map(([t, s]) => `${t.toLocaleLowerCase("tr-TR")} (${s} kişi)`).join(", ")}.` : "",
            `Ayda yaklaşık ${dk(v.otomasyonSaat)} saat tekrarlayan veri, evrak ve iletim işi otomasyon adayı.`
        ].filter(Boolean);
        const aksiyon = raporAksiyonlari(v);
        if (nt.isler.length) aksiyon.push(["Orta", "Görev çakışması", `${nt.isler.length} iş birden fazla bölümde yürütülüyor (en yaygın: ${nt.isler.slice(0, 3).map((x) => `${x.ad.toLocaleLowerCase("tr-TR")}, ${x.birimSayisi} birim`).join("; ")}); her biri için tek sorumlu birim belirlenmeli, diğer birimlerin rolü (destek / bilgi) görev tanımlarına yazılmalı.`, "Üst yönetim, birim yöneticileri"]);
        if (nt.harici.length || nt.yapilmamasi.length || nt.talimat.length) {
            const i = aksiyon.findIndex((a) => a[1] === "Görev netliği");
            if (i >= 0) aksiyon.splice(i, 1);
            aksiyon.push(["Orta", "Yetki ve sorumluluk", `${nt.harici.length} kişi iş tanımı dışında iş yürütüyor, ${nt.yapilmamasi.length} iş yapan kişi tarafından başka bir kadronun işi sayılıyor, ${nt.talimat.length} kişi amiri dışında en az 3 kişiden talimat alıyor; bu işler gerekli yetkiyle görev tanımına eklenmeli ya da sahibi olan birime devredilmeli, talimat zinciri netleştirilmeli.`, "Birim yöneticileri, İK"]);
        }
        if (e.kontrolsuz) aksiyon.push(["Orta", "Kontrol ve onay", `${e.kontrolsuz} iş için kontrol / onay eden belirtilmemiş; kontrol noktaları ve sorumluları tanımlanmalı.`, "Birim yöneticileri, Kalite"]);
        const sira = { "Yüksek": 0, "Orta": 1, "Düşük": 2 };
        aksiyon.sort((a, b) => sira[a[0]] - sira[b[0]]);

        // Zamanın en büyük payı: her görevin kişinin zamanındaki payı (kişi başı toplam %100) üzerinden
        const enBuyukPay = (ks) => { const p = e.profil(ks).find((z) => z.oran > 0); return p ? `${p.ad} ${yuzdeMetin(p.oran)}` : "-"; };
        // Bölüm tablosu
        const bolumSatiri = (b, ks) => {
            const x = ks.map(kisiKosullari);
            const fk = new Map();
            x.forEach((z) => z.faktorler.forEach((f) => fk.set(f, (fk.get(f) || 0) + 1)));
            return [b, ks.length, virgul(ort(ks.map((k) => parseFloat(k.cevaplar.memnuniyet)))),
                ks.filter((k) => evetHayir(k.cevaplar.personel_sikintisi) === "Evet").length,
                enBuyukPay(ks),
                riskSinifi(Math.max(-1, ...x.map((z) => z.kaza ?? -1)) < 0 ? null : Math.max(...x.map((z) => z.kaza ?? 0))),
                [...fk.entries()].sort((a, c) => c[1] - a[1]).slice(0, 2).map(([f]) => f).join(", ") || "-",
                virgul(ort(x.map((z) => z.mesai)))];
        };
        const bolumSatir = v.anaBolumler.flatMap(([ana, ks]) => {
            const altlar = grupla(ks, (k) => v.birim.get(k.id).alt);
            const satirlar = [bolumSatiri(ana, ks)];
            // Ana bölüm satırı bölümün tamamıdır; altında yalnız alt bölümler (bölüm düzeyindeki roller ayrı satır olmaz)
            altlar.filter(([a]) => a).forEach(([a, aks]) => satirlar.push(bolumSatiri(`   ↳ ${a}`, aks)));
            return satirlar;
        });
        // Kademe bazında işe alım
        const kademeler = new Map();
        liste.forEach((k) => { const d = kademe(k); if (!kademeler.has(d)) kademeler.set(d, []); kademeler.get(d).push(k); });
        const kademeSatir = KADEME_SIRASI.filter((d) => kademeler.has(d)).map((d) => {
            const p = iseAlimProfili(kademeler.get(d));
            const bul = (kr) => p.satirlar.find((s) => s.kriter === kr)?.oneri || "-";
            const temel = p.satirlar.filter((s) => s.kriter === "Yetkinlik" && s.durum === "Temel").slice(0, 4).map((s) => s.oneri).join(", ") || "-";
            return [d, p.n, bul("Asgari eğitim düzeyi"), bul("Asgari deneyim süresi"), temel, bul("Fiziksel efor"), bul("İş başı eğitim süresi")];
        });
        // Zaman dağılımı: tüm görüşmelerde zamanın iş türlerine payı
        const zamanDag = e.profil(liste).filter((z) => z.oran > 0);
        const sinifli = zamanDag.reduce((t, z) => t + z.oran, 0);
        if (zamanDag.length && sinifli < 0.995) zamanDag.push({ ad: "Diğer (bir türe bağlanamayan)", oran: 1 - sinifli });
        const egitimTur = Object.entries(EGITIM_TURLERI).map(([t, ad]) => [ad, new Set(liste.filter((k) => egitimIhtiyaclari(k).some((x) => x.tur === t && x.konu !== TEMEL_ISG)).map((k) => k.id)).size])
            .filter(([, s]) => s).sort((a, b) => b[1] - a[1]);
        const perfKademe = KADEME_SIRASI.filter((d) => kademeler.has(d)).map((d) => {
            const ks = kademeler.get(d);
            const g = grupGostergeleri(ks);
            const boyut = (b) => g.filter((x) => x.boyut === b).length;
            return [d, ks.length, boyut("Verimlilik"), boyut("Kalite"), boyut("Zamanlılık"), boyut("Uyum ve kontrol"), boyut("Yönetim"), boyut("Güvenlik")];
        });
        // Bölüm ve vardiya kırılımı: vardiyalar görüşmede söylendiği gibi (çoğunlukla amir adıyla) anılır
        const VARDIYA_YOK = "(belirtilmemiş)";
        const vardiyaHaritasi = new Map();
        liste.forEach((k) => { const d = alanDegeri(k, "vardiya") || VARDIYA_YOK; if (!vardiyaHaritasi.has(d)) vardiyaHaritasi.set(d, []); vardiyaHaritasi.get(d).push(k); });
        const vardiyalar = [...vardiyaHaritasi.entries()].sort((a, b) => (a[0] === VARDIYA_YOK) - (b[0] === VARDIYA_YOK) || b[1].length - a[1].length || karsilastir(a[0], b[0]));
        const vardiyaVar = vardiyalar.some(([d]) => d !== VARDIYA_YOK);
        // Çapraz tabloda en çok 7 vardiya sütunu; kalanlar "Diğer"
        const sutunlar = vardiyalar.length > 8
            ? [...vardiyalar.filter(([d]) => d !== VARDIYA_YOK).slice(0, 7).map(([d]) => d), "Diğer", ...(vardiyaHaritasi.has(VARDIYA_YOK) ? [VARDIYA_YOK] : [])]
            : vardiyalar.map(([d]) => d);
        const sutunu = (k) => { const d = alanDegeri(k, "vardiya") || VARDIYA_YOK; return sutunlar.includes(d) ? d : "Diğer"; };
        const caprazSatir = v.bolumler.map(([b, ks]) => [b, ...sutunlar.map((d) => ks.filter((k) => sutunu(k) === d).length), ks.length]);
        const caprazToplam = ["Toplam", ...sutunlar.map((d) => liste.filter((k) => sutunu(k) === d).length), liste.length];
        const vardiyaSatir = vardiyalar.map(([d, ks]) => {
            const n = ks.length, x = ks.map(kisiKosullari);
            const sik = ks.filter((k) => evetHayir(k.cevaplar.personel_sikintisi) === "Evet").length;
            return [d, n, virgul(ort(ks.map((k) => parseFloat(k.cevaplar.memnuniyet)))), `${sik} / ${n}`,
                enBuyukPay(ks),
                x.filter((z) => (z.kaza ?? 0) >= 6 || (z.meslek ?? 0) >= 6).length, virgul(ort(x.map((z) => z.mesai))),
                ks.filter((k) => iklimIsaretleri(k).kategoriler.length).length];
        });
        return { v, e, nt, ss, filtre, tarih, yuzdeMetin, siralanan, kucukBolum, oz, aksiyon, bolumSatir, kademeler, kademeSatir, zamanDag, egitimTur, perfKademe,
            vardiyaVar, sutunlar, caprazSatir, caprazToplam, vardiyaSatir };
    }

    function yonetimRaporuHtml(liste) {
        const { v, e, nt, ss, filtre, tarih, yuzdeMetin, siralanan, kucukBolum, oz, aksiyon, bolumSatir, kademeSatir, zamanDag, egitimTur, perfKademe,
            vardiyaVar, sutunlar, caprazSatir, caprazToplam, vardiyaSatir } = raporOzeti(liste);
        const cubukSatir = (dizi, toplam) => { const max = Math.max(1, ...dizi.map(([, s]) => s)); return dizi.map(([ad, s]) => [ad, rCubuk(s / max, `${s} (${yuzde(s, toplam)})`)]); };

        // Bölüm profilleri (küçük bölümlerde iklim sayısı gizlenir)
        const profiller = v.bolumler.map(([b, ks]) => {
            const n = ks.length;
            const mem = ort(ks.map((k) => parseFloat(k.cevaplar.memnuniyet)));
            const kos = ks.map(kisiKosullari);
            const fk = new Map();
            kos.forEach((x) => x.faktorler.forEach((f) => fk.set(f, (fk.get(f) || 0) + 1)));
            const enYuksekKaza = Math.max(-1, ...kos.map((x) => x.kaza ?? -1));
            const egit = new Map();
            ks.forEach((k) => egitimIhtiyaclari(k).filter((x) => x.konu !== TEMEL_ISG).forEach((x) => egit.set(x.konu, (egit.get(x.konu) || 0) + (x.oncelik === 2 ? 2 : 1))));
            const tema = new Map();
            ks.forEach((k) => new Set(["verimlilik_onerileri", "performans_artirma", "iyilestirme_engelleri"].flatMap((a) => maddeler(k.cevaplar[a]).flatMap(temalariBul))).forEach((t) => tema.set(t, (tema.get(t) || 0) + 1)));
            const pr = e.profil(ks).filter((x) => x.oran > 0).slice(0, 3);
            const iklimN = ks.filter((k) => iklimIsaretleri(k).kategoriler.length).length;
            const devret = ks.reduce((t, k) => t + tabloSatirlari(k.cevaplar, "yapilmamasi", "is").filter((r) => !YOK_DEGER.test(String(r.is).trim())).length, 0);
            const maddeler_ = [
                `Memnuniyet ${virgul(mem)} / 5; ${ks.filter((k) => evetHayir(k.cevaplar.personel_sikintisi) === "Evet").length}/${n} kişi personel sıkıntısı belirtiyor.`,
                pr.length ? `Zamanın gittiği işler: ${pr.map((x) => `${x.ad.toLocaleLowerCase("tr-TR")} ${yuzdeMetin(x.oran)}`).join(", ")}.` : "",
                `Çalışma koşulları: ${[...fk.entries()].sort((a, c) => c[1] - a[1]).slice(0, 3).map(([f]) => f.toLocaleLowerCase("tr-TR")).join(", ") || "belirtilmemiş"}; en yüksek iş kazası riski ${riskSinifi(enYuksekKaza < 0 ? null : enYuksekKaza).toLocaleLowerCase("tr-TR")}.`,
                egit.size ? `Öncelikli eğitimler: ${[...egit.entries()].sort((a, c) => c[1] - a[1]).slice(0, 3).map(([kn]) => kn).join(", ")}.` : "",
                tema.size ? `Öneri ve engel temaları: ${[...tema.entries()].sort((a, c) => c[1] - a[1]).slice(0, 3).map(([t]) => t.toLocaleLowerCase("tr-TR")).join(", ")}.` : "",
                devret ? `${devret} iş başka bir kadroya ait görülüyor.` : "",
                `Çalışma iklimi işareti olan görüşme: ${iklimN}.`
            ].filter(Boolean);
            return `<h3>${esc(b)} <span class="admin-not">(${n} görüşme)</span></h3><ul>${maddeler_.map((m) => `<li>${esc(m)}</li>`).join("")}</ul>`;
        }).join("");

        const bolumler = [
            ["Yönetici özeti", `<ul>${oz.map((m) => `<li>${esc(m)}</li>`).join("")}</ul>`],
            ["Önerilen aksiyonlar", rTablo(["Öncelik", "Alan", "Aksiyon", "Önerilen sorumlu"], aksiyon, "Aksiyon önerisi çıkmadı.")],
            ["Öncelikli bölümler", `<p class="admin-not"><strong>Öncelik puanı (0–100)</strong>: personel sıkıntısı belirtenlerin, İSG riskini yüksek görenlerin ve iklim işareti olanların oranı, memnuniyet düşüklüğü ((5 − ortalama) / 4) ve kişi başı iyileştirme talebinin (madde / 5, en çok 1) ortalaması × 100.
                    Puan yükseldikçe bölüm daha çok müdahale gerektirir. Görüşme sayısı az olan bölümlerde puan bir iki kişinin cevabıyla belirlenir.</p>
                ${rTablo(["Bölüm", "Görüşme", "Öncelik puanı", "Personel sıkıntısı belirten", "İSG riskini yüksek gören", "İklim işareti olan", "Memnuniyet"], siralanan.map((o) => [
                    o.b, o.n, rCubuk(o.skor / 100, String(Math.round(o.skor))), yuzdeMetin(o.bilesen.sikinti), yuzdeMetin(o.bilesen.risk), yuzdeMetin(o.bilesen.iklim), virgul(o.mem)]),
                    "En az 3 görüşmeli bölüm yok.")}
                ${kucukBolum.length ? `<p class="admin-not">Sıralamaya alınmayan az görüşmeli bölümler: ${esc(kucukBolum.join(", "))}.</p>` : ""}`],
            ["Organizasyon ve kadro", `${rTablo(["Bölüm", "Kişi", "Memnuniyet", "Personel sıkıntısı belirten", "Zamanın en büyük payı", "En yüksek kaza riski", "Başlıca ortam koşulları", "Fazla mesai (saat/ay)"], bolumSatir)}
                <p><strong>Organizasyon yapısı</strong> (Organizasyon sekmesindeki tanım${sozluk._yapi ? "" : "; henüz onaylanmamış, panel önerisi"}):</p>
                <ul>${e.orgAgac.map((x) => `<li><strong>${esc(x.d)}</strong>${x.altlar.length ? `: ${esc(x.altlar.join(", "))}` : ""}</li>`).join("")}</ul>
                <p>${v.orgIsteyen} kişi organizasyon şemasında değişiklik öneriyor; ${v.devret} iş, yapan kişi tarafından başka bir kadroya ait görülüyor.</p>`],
            ...(vardiyaVar ? [["Bölüm ve vardiya kırılımı", `<p class="admin-not">Vardiyalar görüşmede söylendiği gibi, çoğunlukla vardiya amirinin adıyla anılır; farklı yazımlar
                    Ad Eşleme sekmesinde birleştirilebilir. Personel sıkıntısı belirten: "personel sıkıntısı çekiyor musunuz?" (5.8) sorusuna evet diyen kişi / vardiyadaki görüşme.
                    İklim işareti olan: görüşmesinde psikolojik taciz / baskı, aşağılama, ayrımcılık / kayırma, çatışma, rol belirsizliği, iş yükü dağılımında adaletsizlik ya da iletişim sorunu ifadesi geçen kişi sayısı (doğrulanmamış beyan).</p>
                <p><strong>Bölüm × vardiya</strong> (kişi sayısı):</p>
                ${rTablo(["Bölüm", ...sutunlar, "Toplam"], [...caprazSatir.map((r) => r.map((h, i) => (i && !h ? "" : h))), caprazToplam])}
                <p><strong>Vardiya karşılaştırması</strong>:</p>
                ${rTablo(["Vardiya", "Kişi", "Memnuniyet", "Personel sıkıntısı belirten", "Zamanın en büyük payı", "İSG riskini yüksek gören", "Fazla mesai (saat/ay)", "İklim işareti olan"], vardiyaSatir)}`]] : []),
            ["Zaman dağılımı, görev profili ve verimlilik", `<p>Görev süreleri çalışan beyanıdır; aynı anda yürüyen işler ayrı yazıldığından beyan toplamları kapasite ölçüsü olarak
                    yorumlanmamıştır. Her görevin kişinin zamanındaki payı esas alınmıştır (görev süresi / kişinin tüm görevlerinin süresi; kişi başı toplam %100).
                    Tüm görüşmelerde zamanın iş türlerine dağılımı:</p>
                ${rTablo(["İş türü", "Zaman payı"], zamanDag.map((z) => [z.ad, rCubuk(z.oran / Math.max(...zamanDag.map((x) => x.oran)), yuzdeMetin(z.oran))]), "Görev süresi bilgisi yok.")}
                <p><strong>Görev profili:</strong> departman bazında zamanın iş türlerine dağılımı (görev metnindeki anahtar kelimelere göre; bir türe bağlanamayan görevler gösterilmez).</p>
                ${rTablo(["Departman", "Görüşme", "1.", "2.", "3."], e.gorevProfili.map((x) => [x.d, x.n, ...x.p.slice(0, 3).map((y) => y.oran ? `${y.ad} ${yuzdeMetin(y.oran)}` : "-")]))}
                <p>Ayda yaklaşık <strong>${dk(v.otomasyonSaat)} saat</strong> tekrarlayan veri, evrak ve iletim işi otomasyon adayıdır (${durum.sureEsasi === "olcekli" ? "görev payı × kişi başı ayda 180 saat" : esc(SURE_ESASLARI[durum.sureEsasi])}).
                    ${e.tekrarlar.length} görev birden çok kişi tarafından (benzer biçimde) yapılıyor; en yaygınları:</p>
                ${rTablo(["Görev", "Yapan kişi", "Bölüm sayısı"], e.tekrarlar.slice(0, 6).map((t) => [t.metin, t.kisi, t.bolum]), "Birden çok kişide ortak görev yok.")}`],
            ["Süreç ve iş akışı", `<p>Birimler arasında en çok zaman alan belge akışları (gelen ve giden belgeler; aylık süre):</p>
                ${rTablo(["Gönderen", "Alan", "Belge", "Aylık saat"], e.akislar.map((a) => [a.kaynak, a.hedef, a.belge, virgul(a.saat)]), "Belge akışı cevabı yok.")}
                <p>${e.kontrolsuz} iş için kontrol / onay eden belirtilmemiştir (3.6).</p>`],
            ["Görev çakışması, sorumluluk ve yetki", `<p class="admin-not">Görev tablosu (2.1), iş tanımı dışındaki işler (10) ve yapılmaması gereken işler (5.1) birlikte taranmıştır.
                    Bir iş en az iki farklı ünvan ve iki farklı bölüm / alt bölümde geçiyorsa "birden fazla birimde yürütülen iş" sayılır; aynı ünvandaki kişilerin ortak işi sayılmaz.</p>
                <p><strong>Birden fazla birimde yürütülen işler:</strong> ${nt.isler.length} iş; ${nt.tartismali.length === nt.isler.length ? "tamamında" : `${nt.tartismali.length} tanesinde`} yapanlardan en az biri işin kendi tanımı dışında olduğunu belirtiyor.
                    Her iş için tek sorumlu birim belirlenmeli, diğer birimlerin rolü (destek / bilgi) görev tanımlarında yazılmalıdır.</p>
                ${rTablo(["İş", "Kişi", "Ünvan", "Bölüm (alt bölüm)", "Tanımı dışında yaptığını belirten (kişi)", "Çalışanların önerdiği sahip"],
                    nt.isler.map((x) => [x.ad, x.kisiler.length, x.unvan, x.bolumler.join(", "), x.disari.length || "-", x.kadrolar.slice(0, 3).map((m) => metinKisalt(raporGizli(m), 50)).join(" / ") || "-"]),
                    "Birden fazla bölümde yürütülen ortak iş bulunamadı.")}
                <p><strong>Sorumluluğu net tanımlanmamış işler:</strong></p>
                <ul>
                    <li>${nt.sahipsiz.length} iş "yapılmaması gereken" olarak yazılmış ama kimin yapması gerektiği belirtilmemiş.</li>
                    <li>${nt.kontrolsuz.length} işin kontrol / onay edeni yok.</li>
                    <li>${nt.tanimsiz.length} kişi iş tanımının olmadığını ya da bilmediğini söylüyor.</li>
                    <li>${nt.talimat.length} kişi bağlı olduğu amir dışında en az 3 kişiden talimat alıyor${nt.talimat.length ? ` (en sık ünvanlar: ${esc(enSik(nt.talimat.map((x) => alanDegeri(x.k, "unvan_pozisyon"))).slice(0, 4).join(", "))})` : ""}.</li>
                </ul>
                <p><strong>Yetki ve sorumluluk dışında yürütülen işler:</strong> ${nt.harici.length} kişi iş tanımı dışında iş yaptığını belirtiyor; ${nt.yapilmamasi.length} iş,
                    yapan kişi tarafından yapılmaması gereken iş olarak görülüyor; ${nt.yetkiIsteyen.length} kişi sorumluluğu için ek yetki istiyor. Bölüm bazında kişi sayıları:</p>
                ${rTablo(["Bölüm", "Kişi", "İş tanımı dışında iş yapan", "Yapılmaması gereken iş (madde)", "3+ kişiden talimat alan", "Ek yetki isteyen"], nt.bolumSatir.map((r) => r.map((h, i) => (i > 1 && !h ? "-" : h))))}
                ${nt.disKonu.length ? `<p>Tanımı dışında yapılan işlerde sık geçen konular (kişi): ${esc(nt.disKonu.slice(0, 8).map(([a, n]) => `${a} (${n})`).join(", "))}.</p>` : ""}`],
            ["Riskler: yedeklilik, hata ve yetki", `<p><strong>Vekâlet edeni olmayan kritik pozisyonlar</strong> (${v.yedekRisk} kişi):</p>
                ${rTablo(["Ünvan", "Kişi", "Kritiklik nedeni"], e.kritik.slice(0, 15).map((x) => [x.u, x.kisi, [...x.nedenler].join(", ")]), "Kritik ve yedeksiz pozisyon yok.")}
                <p><strong>Hata ve kontrol boşlukları:</strong> ${e.hatalar.length} olası hata yazıldı; ${e.hatalar.filter((h) => h.neden.includes("kurum dışına")).length} tanesi kurum dışına yansıyabiliyor,
                    ${e.hatalar.filter((h) => h.neden.includes("giderilemiyor")).length} tanesi giderilemiyor, ${e.hatalar.filter((h) => h.neden.includes("yalnızca kendisi")).length} tanesini yalnızca çalışanın kendisi fark edebiliyor.
                    En sık hata konuları:</p>
                ${rTablo(["Konu", "Hata"], cubukSatir([...e.hataKonu.entries()].sort((a, b) => b[1] - a[1]).slice(0, 8), e.hatalar.length), "Olası hata cevabı yok.")}
                <p><strong>Yetki uyumu:</strong> ${e.yetkiIsteyen.length} kişi mevcut yetkileri dışında olması gereken yetkiler belirtiyor${e.yetkiTema.length ? `; sık geçen ifadeler: ${esc(e.yetkiTema.map((t) => `${t.kelime} (${t.kisi})`).join(", "))}` : ""}.</p>`],
            ["Görev tanımı ve işe alım kriterleri", `<p class="admin-not">Kademe bazında görüşmelerden çıkarılan öneriler; tüm kriterler ve ünvan bazında görev tanımları panelin Görev Tanımı sekmesinden alınabilir.</p>
                ${rTablo(["Kademe", "Görüşme", "Asgari eğitim", "Deneyim", "Temel yetkinlikler", "Fiziksel efor", "İş başı eğitimi"], kademeSatir)}`],
            ["Eğitim ihtiyaçları", `<p>${ISE_GIRIS_NOTU} Eğitim türlerine göre ihtiyacı olan kişi sayısı:</p>
                ${rTablo(["Tür", "Kişi"], cubukSatir(egitimTur, v.n))}
                <p>Öncelikli konular:</p>
                ${rTablo(["Eğitim konusu", "Tür", "Kişi", "Yüksek öncelikli"], v.egitimListe.slice(0, 12).map((x) => [x.konu, EGITIM_TURLERI[x.tur], x.kisi, x.yuksek]))}`],
            ["Performans yönetimi", `<p>${v.olculmuyor} kişi (${yuzde(v.olculmuyor, v.n)}) faaliyet sonuçlarının ölçülmediğini söylüyor; ${v.gostergeYazan} kişi gösterge tanımlayabildi. Panelin her kademe için
                    önerdiği gösterge sayısı (boyut bazında; hedefler birim yöneticileriyle kesinleştirilmelidir):</p>
                ${rTablo(["Kademe", "Görüşme", "Verimlilik", "Kalite", "Zamanlılık", "Uyum", "Yönetim", "Güvenlik"], perfKademe)}`],
            ["Çalışma koşulları", `<p>${v.kazaYuksek} çalışan iş kazası, ${v.meslekYuksek} çalışan meslek hastalığı riskini yüksek değerlendiriyor (şiddet × sıklık ≥ 6). Ortam koşulları:</p>
                ${rTablo(["Ortam koşulu", "Kişi"], cubukSatir([...v.faktor.entries()].sort((a, b) => b[1] - a[1]).slice(0, 8), v.n))}
                <p>Açık uçlu cevaplardaki iyileştirme talepleri:</p>
                ${rTablo(["Kategori", "Madde"], cubukSatir([...v.iyilestirme.entries()].sort((a, b) => b[1] - a[1]), [...v.iyilestirme.values()].reduce((t, x) => t + x, 0)))}`],
            ["Çalışma iklimi", `<p class="admin-not">İşaretler çalışan beyanlarından anahtar kelimeyle çıkarılmıştır, doğrulanmış bulgu değildir; İK / etik kurul
                    sürecinde ilgili taraflar dinlenerek ele alınmalıdır.</p>
                <p>${v.iklim.filter((x) => x.sosyalVar).length} kişi sosyal sorun bildirdi, ${v.iklim.filter((x) => x.kategoriler.length).length} görüşmede en az bir iklim işareti var.</p>
                ${rTablo(["Kategori", "Görüşme"], v.iklimKat)}`],
            ["Sosyal sorunlar (4.6.2)", `<p class="admin-not">4.6.2: "Çalışma ortamında yaşadığınız sosyal sorunlar (ayrımcılık, alay, mobbing vb.)". Beyanlar doğrulanmamıştır;
                    İK / etik kurul süreciyle, ilgili taraflar dinlenerek ele alınmalıdır. Bir cevap birden çok konuya girebilir.</p>
                <p>${v.n} kişiden <strong>${ss.kayitlar.length}</strong> kişi bir sosyal sorun yazdı.</p>
                <p><strong>Konulara göre</strong> (beyan):</p>
                ${rTablo(["Konu", "Beyan"], ss.konu, "Sosyal sorun yazan yok.")}
                <p><strong>Bölümlere göre</strong>:</p>
                ${rTablo(["Bölüm", "Sorun yazan", "Görüşme"], ss.bolum, "Sosyal sorun yazan yok.")}
                ${ss.gecen.length ? `<p><strong>Beyanlarda adı geçen kişiler</strong> (kaç beyanda anıldığı):</p>${rTablo(["Kişi", "Beyan"], ss.gecen)}` : ""}
                <p><strong>Beyanlar</strong>:</p>
                ${rTablo(["Kişi", "Ünvan", "Bölüm", "Konu", "4.6.2 cevabı"], ss.kayitlar.map((x) => [x.k.ad, alanDegeri(x.k, "unvan_pozisyon") || "-",
                    x.bolum.alt ? `${x.bolum.ana} / ${x.bolum.alt}` : x.bolum.ana, x.konular.join(", "), x.metin]), "Sosyal sorun yazan yok.")}`],
            ["İş memnuniyeti", `<p>Ortalama ${virgul(v.memnuniyet)} / 5. Dağılım (1: memnun değil, 5: çok memnun):</p>
                ${rTablo(["Puan", "Kişi"], cubukSatir(e.memnuniyet, e.memnuniyet.reduce((t, [, s]) => t + s, 0)))}`],
            ["Çalışanların önerileri", `<p class="admin-not">5.10 (kurum faaliyetleri için öneriler) ve 5.11 (performansı artırma önerileri); temadan söz eden kişi sayısı.</p>
                ${rTablo(["Tema", "Kişi"], cubukSatir(v.oneriListe.slice(0, 12), v.n), "Öneri cevabı yok.")}`],
            ["İyileştirmenin önündeki engeller", `<p class="admin-not">5.12 (faaliyetlerin iyileştirilmesini zorlaştıran engeller); temadan söz eden kişi sayısı.</p>
                ${rTablo(["Tema", "Kişi"], cubukSatir(v.engelListe.slice(0, 12), v.n), "Engel cevabı yok.")}`],
            ["Bölüm profilleri", profiller],
            ["Yöntem ve sınırlılıklar", `<ul>
                <li>Veriler yarı yapılandırılmış iş analizi görüşmelerinden alınmıştır; serbest metin cevaplar anahtar kelimeyle sınıflandırılmıştır.</li>
                <li>Görev süreleri çalışan beyanıdır; her görevin kişinin zamanındaki payı (kişi başı toplam %100) esas alınmış, beyan toplamları kapasite ölçüsü olarak yorumlanmamıştır.</li>
                <li>Risk değerlendirmesi çalışanın algısıdır; İSG uzmanının risk değerlendirmesiyle karşılaştırılmalıdır.</li>
                <li>Görüşülmeyen çalışanlar kapsama girmez; birimdeki tüm kadroyu temsil etmeyebilir.</li>
                <li>Rapor yalnızca direktöre sunulur; vardiyalar amir adıyla anılır, metinlerdeki kişi adları olduğu gibi bırakılmıştır.</li>
            </ul>`]
        ];
        return `<article class="admin-tanim admin-rapor" id="raporBelge">
            <h1>İş Analizi Yönetim Raporu</h1>
            <p><strong>Tarih:</strong> ${esc(tarihFormatlaTR(bugun()))} · <strong>Görüşme dönemi:</strong> ${esc(tarih)} · <strong>Kapsam:</strong> ${v.n} çalışan, ${v.kapsam}
                ${filtre.length ? ` · <strong>Filtre:</strong> ${esc(filtre.join(", "))}` : ""}</p>
            <p class="admin-not">Bulgular çalışan beyanlarına dayanır ve birim yöneticileriyle doğrulanmalıdır.</p>
            <p><strong>İçindekiler</strong></p>
            <ol>${bolumler.map(([b]) => `<li>${esc(b)}</li>`).join("")}</ol>
            ${bolumler.map(([b, h], i) => `<h2>${i + 1}. ${esc(b)}</h2>${h}`).join("\n")}
        </article>`;
    }

    // =====================================================================
    // Yönetim raporu sunumu (.pptx): dış kütüphane olmadan PizZip ile Office Open XML üretilir.
    // 16:9; içerik raporOzeti ile aynı veriden gelir. Logolar ve
    // "hazırlayan" bilgisi Sunum ayarlarından (yalnızca bu tarayıcıda) okunur.
    // =====================================================================
    const EMU = 914400;
    const SUNUM_W = 13.333, SUNUM_H = 7.5;
    const RENK = {
        koyu: "172033", laci: "1B2B4B", laciCizgi: "34466B", laciMetin: "C7D2E5", vurgu: "9DB7F5", soluk: "667085",
        ana: "2563EB", zemin: "F3F6FB", zebra: "F7F9FC", cizgi: "D9E0EC", beyaz: "FFFFFF",
        kirmizi: "B42318", amber: "B54708", gri: "475467"
    };
    const ONCELIK_RENK = { "Yüksek": RENK.kirmizi, "Orta": RENK.amber, "Düşük": RENK.gri };
    const xs = (m) => String(m ?? "").replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");
    const emu = (inc) => Math.round(inc * EMU);
    const NS = 'xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships" xmlns:p="http://schemas.openxmlformats.org/presentationml/2006/main"';
    const GRUP = '<p:nvGrpSpPr><p:cNvPr id="1" name=""/><p:cNvGrpSpPr/><p:nvPr/></p:nvGrpSpPr><p:grpSpPr><a:xfrm><a:off x="0" y="0"/><a:ext cx="0" cy="0"/><a:chOff x="0" y="0"/><a:chExt cx="0" cy="0"/></a:xfrm></p:grpSpPr>';

    // ---- Sunum ayarları: logolar ve hazırlayan (localStorage; kullanılamazsa varsayılanlar) ----
    const SUNUM_AYAR = "is_analizi_sunum_ayar";
    const VARSAYILAN_HAZIRLAYAN = "Agromey Aydın İnsan Kaynakları";
    const SUNUM_LOGOLARI = [
        { ad: "kilic", baslik: "Kılıç Holding", yazi: "KILIÇ HOLDİNG", varsayilan: "assets/logo-kilic.jpg" },
        { ad: "agromey", baslik: "Agromey", yazi: "AGROMEY", varsayilan: null }
    ];
    function sunumAyari() {
        try { return JSON.parse(localStorage.getItem(SUNUM_AYAR) || "{}") || {}; } catch { return {}; }
    }
    function sunumAyarYaz(a) {
        try { localStorage.setItem(SUNUM_AYAR, JSON.stringify(a)); return true; } catch {
            alert("Ayar kaydedilemedi (tarayıcı deposu kapalı ya da dolu olabilir).");
            return false;
        }
    }
    const sunumHazirlayan = () => String(sunumAyari().hazirlayan ?? "").trim() || VARSAYILAN_HAZIRLAYAN;
    const dataUrlOku = (blob) => new Promise((ok, hata) => { const r = new FileReader(); r.onload = () => ok(r.result); r.onerror = hata; r.readAsDataURL(blob); });

    // Logoyu sunuma girecek hale getirir: { ad, yazi, ext, veri (base64), w, h } ya da { yok: true }
    async function sunumLogosu(tanim) {
        let url = sunumAyari().logolar?.[tanim.ad] || null;
        if (!url && tanim.varsayilan) {
            try {
                const yanit = await fetch(tanim.varsayilan);
                if (yanit.ok) url = await dataUrlOku(await yanit.blob());
            } catch { url = null; }
        }
        const m = url && /^data:image\/(png|jpe?g);base64,(.+)$/.exec(url);
        if (!m) return { ...tanim, yok: true };
        const boyut = await new Promise((ok) => { const i = new Image(); i.onload = () => ok({ w: i.naturalWidth, h: i.naturalHeight }); i.onerror = () => ok(null); i.src = url; });
        if (!boyut || !boyut.w || !boyut.h) return { ...tanim, yok: true };
        return { ...tanim, ext: m[1] === "png" ? "png" : "jpeg", veri: m[2], ...boyut };
    }

    function sunumAyarHtml() {
        const logolar = sunumAyari().logolar || {};
        const satir = (t) => {
            const src = logolar[t.ad] || t.varsayilan;
            return `<div class="admin-sunum-logo"><span>${esc(t.baslik)} logosu</span>
                ${src ? `<img src="${esc(src)}" alt="${esc(t.baslik)} logosu">` : `<em class="admin-not">yüklenmedi; sunumda "${esc(t.yazi)}" yazısı kullanılır</em>`}
                <label class="button ghost small">Logo seç<input type="file" accept="image/png,image/jpeg" data-sunum-logo="${t.ad}" hidden></label>
                ${logolar[t.ad] ? `<button type="button" class="button ghost small" data-sunum-logo-sil="${t.ad}">${t.varsayilan ? "Varsayılana dön" : "Kaldır"}</button>` : ""}</div>`;
        };
        return `<details class="admin-sunum-ayar"${durum.sunumAyarAcik ? " open" : ""}><summary>Sunum ayarları (logolar, hazırlayan)</summary>
            <label class="admin-sunum-hazirlayan">Hazırlayan <input type="text" data-sunum-hazirlayan value="${esc(sunumHazirlayan())}"></label>
            ${SUNUM_LOGOLARI.map(satir).join("")}
            <p class="admin-not">Logolar PowerPoint sunumunun kapağında, her slaytın üst köşesinde ve kapanışta yer alır. PNG ya da JPG, en çok 600 KB; yalnızca bu tarayıcıda saklanır.</p></details>`;
    }

    // ---- Slayt çizimi ----
    // Paragraf: { t, sz (pt), b, renk, madde, hiza: "l"|"ctr"|"r", bosluk (1/100 pt), spc (harf aralığı) }
    const run = (p) => `<a:r><a:rPr lang="tr-TR" sz="${Math.round((p.sz || 16) * 100)}"${p.b ? ' b="1"' : ""}${p.spc ? ` spc="${p.spc}"` : ""} dirty="0"><a:solidFill><a:srgbClr val="${p.renk || RENK.koyu}"/></a:solidFill><a:latin typeface="Calibri"/><a:cs typeface="Calibri"/></a:rPr><a:t>${xs(p.t)}</a:t></a:r>`;
    const paragraf = (p) => `<a:p><a:pPr algn="${p.hiza || "l"}"${p.madde ? ' marL="285750" indent="-285750"' : ""}><a:spcAft><a:spcPts val="${p.bosluk ?? 400}"/></a:spcAft>${p.madde ? `<a:buClr><a:srgbClr val="${RENK.ana}"/></a:buClr><a:buFont typeface="Arial"/><a:buChar char="•"/>` : "<a:buNone/>"}</a:pPr>${run(p)}</a:p>`;

    function yeniSlayt() {
        let id = 2;
        const sekiller = [];
        const resimler = []; // bu slaytta kullanılan logolar (sırası ilişki numarasını verir)
        const konum = (x, y, w, h) => `<a:xfrm><a:off x="${emu(x)}" y="${emu(y)}"/><a:ext cx="${emu(w)}" cy="${emu(h)}"/></a:xfrm>`;
        const s = {
            resimler,
            metin(x, y, w, h, paragraflar, { dikey = "t", zemin = null } = {}) {
                const ps = (Array.isArray(paragraflar) ? paragraflar : [paragraflar]).map((p) => (typeof p === "string" ? { t: p } : p));
                sekiller.push(`<p:sp><p:nvSpPr><p:cNvPr id="${id++}" name="Metin ${id}"/><p:cNvSpPr txBox="1"/><p:nvPr/></p:nvSpPr>
                    <p:spPr>${konum(x, y, w, h)}<a:prstGeom prst="rect"><a:avLst/></a:prstGeom>${zemin ? `<a:solidFill><a:srgbClr val="${zemin}"/></a:solidFill>` : "<a:noFill/>"}</p:spPr>
                    <p:txBody><a:bodyPr wrap="square" lIns="91440" tIns="45720" rIns="91440" bIns="45720" anchor="${dikey}"><a:noAutofit/></a:bodyPr><a:lstStyle/>${ps.map(paragraf).join("")}</p:txBody></p:sp>`);
                return s;
            },
            // adj: köşe yuvarlaklığı (roundRect; 0-50000)
            kutu(x, y, w, h, renk, sekil = "rect", adj = null) {
                sekiller.push(`<p:sp><p:nvSpPr><p:cNvPr id="${id++}" name="Şekil ${id}"/><p:cNvSpPr/><p:nvPr/></p:nvSpPr>
                    <p:spPr>${konum(x, y, w, h)}<a:prstGeom prst="${sekil}"><a:avLst>${adj == null ? "" : `<a:gd name="adj" fmla="val ${adj}"/>`}</a:avLst></a:prstGeom><a:solidFill><a:srgbClr val="${renk}"/></a:solidFill><a:ln><a:noFill/></a:ln></p:spPr></p:sp>`);
                return s;
            },
            // Logoyu kutuya oranını bozmadan sığdırır; logo yoksa adını yazı olarak koyar
            logo(logo, x, y, maxW, maxH, hiza = "ctr", yaziRenk = RENK.laci) {
                if (!logo || logo.yok) {
                    return s.metin(x, y, maxW, maxH, { t: logo?.yazi || "", sz: Math.max(9, Math.min(30, maxH * 34, (maxW * 72) / (String(logo?.yazi || "").length * 1.15))), b: true, renk: yaziRenk, hiza, spc: 200, bosluk: 0 }, { dikey: "ctr" });
                }
                const olcek = Math.min(maxW / logo.w, maxH / logo.h);
                const w = logo.w * olcek, h = logo.h * olcek;
                const lx = hiza === "r" ? x + maxW - w : hiza === "l" ? x : x + (maxW - w) / 2;
                if (!resimler.includes(logo)) resimler.push(logo);
                sekiller.push(`<p:pic><p:nvPicPr><p:cNvPr id="${id++}" name="${xs(logo.baslik)} logosu" descr="${xs(logo.baslik)} logosu"/><p:cNvPicPr><a:picLocks noChangeAspect="1"/></p:cNvPicPr><p:nvPr/></p:nvPicPr>
                    <p:blipFill><a:blip r:embed="rId${resimler.indexOf(logo) + 2}"/><a:stretch><a:fillRect/></a:stretch></p:blipFill>
                    <p:spPr>${konum(lx, y + (maxH - h) / 2, w, h)}<a:prstGeom prst="rect"><a:avLst/></a:prstGeom></p:spPr></p:pic>`);
                return s;
            },
            // Tablo: ilk satır başlık; hücre metin, sayı ya da { t, renk, b }; satırlar zebra
            tablo(x, y, w, basliklar, satirlar, oranlar, { sz = 11 } = {}) {
                const toplam = oranlar.reduce((a, b) => a + b, 0);
                const genislik = oranlar.map((o) => emu((w * o) / toplam));
                const hucre = (m, baslik, zemin) => {
                    const o = m && typeof m === "object" ? m : { t: m };
                    return `<a:tc><a:txBody><a:bodyPr/><a:lstStyle/>${paragraf({ t: String(o.t ?? ""), sz, b: baslik || o.b, renk: baslik ? RENK.beyaz : (o.renk || RENK.koyu), hiza: "l", bosluk: 0 })}</a:txBody>
                    <a:tcPr marL="73152" marR="73152" marT="45720" marB="45720" anchor="ctr"><a:lnL w="0"><a:noFill/></a:lnL><a:lnR w="0"><a:noFill/></a:lnR><a:lnT w="0"><a:noFill/></a:lnT>
                    <a:lnB w="6350"><a:solidFill><a:srgbClr val="${RENK.cizgi}"/></a:solidFill></a:lnB><a:solidFill><a:srgbClr val="${zemin}"/></a:solidFill></a:tcPr></a:tc>`;
                };
                const yuk = emu((sz * 2.3) / 72);
                const satirXml = (dizi, baslik, zemin) => `<a:tr h="${yuk}">${dizi.map((m) => hucre(m, baslik, zemin)).join("")}</a:tr>`;
                sekiller.push(`<p:graphicFrame><p:nvGraphicFramePr><p:cNvPr id="${id++}" name="Tablo ${id}"/><p:cNvGraphicFramePr><a:graphicFrameLocks noGrp="1"/></p:cNvGraphicFramePr><p:nvPr/></p:nvGraphicFramePr>
                    <p:xfrm><a:off x="${emu(x)}" y="${emu(y)}"/><a:ext cx="${genislik.reduce((a, b) => a + b, 0)}" cy="${yuk * (satirlar.length + 1)}"/></p:xfrm>
                    <a:graphic><a:graphicData uri="http://schemas.openxmlformats.org/drawingml/2006/table"><a:tbl><a:tblPr firstRow="1"/><a:tblGrid>${genislik.map((g) => `<a:gridCol w="${g}"/>`).join("")}</a:tblGrid>
                    ${satirXml(basliklar, true, RENK.laci)}${satirlar.map((r, i) => satirXml(r, false, i % 2 ? RENK.zebra : RENK.beyaz)).join("")}</a:tbl></a:graphicData></a:graphic></p:graphicFrame>`);
                return s;
            },
            // Yatay çubuk grafik: [etiket, değer, (metin)]; tek renk, değer yazıyla
            cubuk(x, y, w, satirlar, { etiketW = 3.6, satirH = 0.42, sz = 13, toplam = null } = {}) {
                const max = Math.max(1, ...satirlar.map((r) => r[1]));
                const cubukW = w - etiketW - 1.3;
                satirlar.forEach(([etiket, deger, metin], i) => {
                    const yy = y + i * satirH;
                    s.metin(x, yy, etiketW, satirH, { t: etiket, sz, hiza: "r", bosluk: 0 }, { dikey: "ctr" });
                    s.kutu(x + etiketW + 0.1, yy + satirH * 0.2, cubukW, satirH * 0.6, RENK.zemin, "roundRect");
                    if (deger > 0) s.kutu(x + etiketW + 0.1, yy + satirH * 0.2, Math.max(0.08, (cubukW * deger) / max), satirH * 0.6, RENK.ana, "roundRect");
                    s.metin(x + etiketW + 0.15 + cubukW, yy, 1.2, satirH, { t: metin ?? (toplam ? `${deger} / ${toplam}` : String(deger)), sz, b: true, renk: RENK.laci, bosluk: 0 }, { dikey: "ctr" });
                });
                return s;
            },
            // Büyük sayı kartı: açık zemin, solda vurgu şeridi
            kart(x, y, w, h, sayi, etiket, renk = RENK.ana) {
                s.kutu(x, y, w, h, RENK.zemin, "roundRect", 5000);
                s.kutu(x, y, 0.07, h, renk);
                s.metin(x + 0.25, y + 0.1, w - 0.4, h * 0.55, { t: sayi, sz: h >= 1.7 ? 34 : 28, b: true, renk, bosluk: 0 }, { dikey: "b" });
                s.metin(x + 0.25, y + h * 0.58, w - 0.4, h * 0.4, { t: etiket, sz: 13, renk: RENK.soluk, bosluk: 0 });
                return s;
            },
            xml: () => `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><p:sld ${NS}><p:cSld><p:spTree>${GRUP}${sekiller.join("")}</p:spTree></p:cSld><p:clrMapOvr><a:masterClrMapping/></p:clrMapOvr></p:sld>`
        };
        return s;
    }

    // İçerik slaytı: üst şerit, başlık, sağ üstte logolar; altta kurum / hazırlayan ve sayfa no
    function icerikSlayti(baslik, altBaslik_, no, toplamNo, ctx) {
        const s = yeniSlayt();
        s.kutu(0, 0, SUNUM_W, 0.09, RENK.laci);
        s.metin(0.6, 0.38, 9.3, 0.72, { t: baslik, sz: 28, b: true, renk: RENK.laci, bosluk: 0 }, { dikey: "b" });
        s.kutu(0.68, 1.14, 0.9, 0.06, RENK.ana);
        if (altBaslik_) s.metin(0.6, 1.24, 9.6, 0.45, { t: altBaslik_, sz: 13, renk: RENK.soluk, bosluk: 0 });
        s.logo(ctx.logolar.agromey, 9.95, 0.34, 1.35, 0.72, "r");
        s.kutu(11.47, 0.45, 0.014, 0.5, RENK.cizgi);
        s.logo(ctx.logolar.kilic, 11.63, 0.3, 1.1, 0.8, "r");
        s.kutu(0.6, 6.88, 12.13, 0.012, RENK.cizgi);
        s.metin(0.6, 6.95, 10.5, 0.36, { t: `Kılıç Holding · İş Analizi Yönetim Raporu   |   Hazırlayan: ${ctx.hazirlayan}`, sz: 10, renk: RENK.soluk, bosluk: 0 }, { dikey: "ctr" });
        s.kutu(12.03, 6.98, 0.7, 0.3, RENK.laci, "roundRect");
        s.metin(12.03, 6.98, 0.7, 0.3, { t: `${no} / ${toplamNo}`, sz: 9, b: true, renk: RENK.beyaz, hiza: "ctr", bosluk: 0 }, { dikey: "ctr" });
        return s;
    }

    const yuzdesiz = (m) => String(m ?? "").replace(/\s*\(%\d+(?:[.,]\d+)?\)/g, "");
    function sunumSlaytlari(liste, ctx) {
        const { v, e, nt, ss, filtre, tarih, yuzdeMetin, siralanan, kucukBolum, oz, aksiyon, bolumSatir, kademeSatir, zamanDag, egitimTur,
            vardiyaVar, sutunlar, caprazSatir, caprazToplam, vardiyaSatir } = raporOzeti(liste);
        const tanimlar = [];
        const ekle = (baslik, alt, ciz, bolum = true) => tanimlar.push({ baslik, alt, ciz, bolum });
        const kisa = (m, n) => metinKisalt(String(m ?? ""), n);
        const isgYuksek = v.kosul.filter((x) => (x.kaza ?? 0) >= 6 || (x.meslek ?? 0) >= 6).length;

        ekle("Bir bakışta", `${v.n} çalışanla yapılan iş analizi görüşmelerinin temel göstergeleri · ${tarih}`, (s) => {
            const kartlar = [
                [String(v.n), "çalışanla görüşüldü", RENK.ana], [String(v.anaBolumler.length), v.altSayisi ? `bölüm (${v.altSayisi} alt bölüm)` : "bölüm", RENK.ana],
                [`${virgul(v.memnuniyet)} / 5`, "ortalama iş memnuniyeti", RENK.ana], [`${v.sikinti} / ${v.n}`, "kişi personel sıkıntısı belirtiyor", RENK.amber],
                [`${v.olculmuyor} / ${v.n}`, "kişinin performansı ölçülmüyor", RENK.amber], [String(isgYuksek), "çalışan İSG riskini yüksek görüyor", RENK.kirmizi],
                [String(v.yedekRisk), "kritik pozisyonda vekil yok", RENK.amber], [`${dk(v.otomasyonSaat)} sa`, "aylık otomasyon adayı iş", RENK.ana]
            ];
            kartlar.forEach(([sayi, etiket, renk], i) => s.kart(0.6 + (i % 4) * 3.08, 2.0 + Math.floor(i / 4) * 2.3, 2.85, 2.0, sayi, etiket, renk));
        }, false);
        // Yönetici özeti: en fazla 6 madde / slayt
        for (let i = 0; i < oz.length; i += 6) {
            ekle(i ? "Yönetici özeti (devam)" : "Yönetici özeti", `${v.n} çalışan · ${v.kapsam} · görüşme dönemi ${tarih}`,
                (s) => s.metin(0.7, 1.9, 11.9, 4.9, oz.slice(i, i + 6).map((m) => ({ t: yuzdesiz(m), sz: 17, madde: true, bosluk: 900 }))), !i);
        }
        // Aksiyonlar: 6 satır / slayt; öncelik renkli
        for (let i = 0; i < aksiyon.length; i += 6) {
            ekle(i ? "Önerilen aksiyonlar (devam)" : "Önerilen aksiyonlar", "Öncelik ve önerilen sorumlu", (s) =>
                s.tablo(0.6, 1.9, 12.13, ["Öncelik", "Alan", "Aksiyon", "Sorumlu"],
                    aksiyon.slice(i, i + 6).map((a) => [{ t: a[0], b: true, renk: ONCELIK_RENK[a[0]] }, { t: a[1], b: true }, kisa(a[2], 320), a[3]]), [1.0, 1.8, 6.6, 2.2], { sz: 12 }), !i);
        }
        if (siralanan.length) {
            ekle("Öncelikli bölüm ve alt bölümler", "Öncelik puanı (0–100) = beş oranın ortalaması × 100: personel sıkıntısı, yüksek İSG riski, iklim işareti, memnuniyet düşüklüğü, iyileştirme talebi", (s) => {
                s.cubuk(0.6, 1.95, 12.1, siralanan.slice(0, 10).map((o) => [`${o.b} (${o.n})`, Math.round(o.skor), String(Math.round(o.skor))]), { satirH: Math.min(0.55, 4.4 / Math.min(10, siralanan.length)) });
            });
        }
        for (let i = 0; i < bolumSatir.length; i += 10) {
            ekle(i ? "Kadro ve memnuniyet (devam)" : "Kadro ve memnuniyet", "Bölüm satırı bölümün tamamıdır; ↳ alt bölümler · personel sıkıntısı: belirten kişi sayısı · zaman payı: görev payları, kişi başı toplam %100", (s) => s.tablo(0.6, 1.9, 12.13,
                ["Bölüm", "Kişi", "Memnuniyet", "Personel sıkıntısı belirten", "Zamanın en büyük payı", "En yüksek kaza riski", "Fazla mesai (saat/ay)"],
                bolumSatir.slice(i, i + 10).map((r) => [{ t: r[0], b: true }, r[1], r[2], r[3], r[4], { t: r[5], renk: r[5] === "Yüksek" ? RENK.kirmizi : RENK.koyu, b: r[5] === "Yüksek" }, r[7]]),
                [2.5, 0.7, 1.2, 1.5, 2.9, 1.7, 1.63], { sz: 12 }), !i);
        }
        if (vardiyaVar) {
            for (let i = 0; i < caprazSatir.length; i += 10) {
                const son = i + 10 >= caprazSatir.length;
                ekle(i ? "Bölüm ve vardiya dağılımı (devam)" : "Bölüm ve vardiya dağılımı", "Kişi sayısı · vardiyalar görüşmede söylendiği gibi (çoğunlukla amir adıyla)", (s) => s.tablo(0.6, 1.9, 12.13,
                    ["Bölüm", ...sutunlar, "Toplam"],
                    [...caprazSatir.slice(i, i + 10).map((r) => r.map((h, j) => (j === 0 || j === r.length - 1 ? { t: h, b: true } : h || ""))),
                        ...(son ? [caprazToplam.map((h) => ({ t: h, b: true }))] : [])],
                    [2.4, ...sutunlar.map(() => 1.2), 0.9], { sz: sutunlar.length > 6 ? 11 : 12 }), !i);
            }
            ekle("Vardiya karşılaştırması", "Personel sıkıntısı belirten: 5.8'e evet diyen / görüşme · İklim işareti olan: taciz, aşağılama, kayırma, çatışma, rol belirsizliği, adaletsizlik ya da iletişim sorunu ifadesi geçen kişi", (s) => s.tablo(0.6, 2.15, 12.13,
                ["Vardiya", "Kişi", "Memnuniyet", "Personel sıkıntısı belirten", "Zamanın en büyük payı", "İSG riskini yüksek gören", "Fazla mesai (saat/ay)", "İklim işareti olan"],
                vardiyaSatir.slice(0, 11).map((r) => [{ t: r[0], b: true }, ...r.slice(1).map((h) => (typeof h === "string" ? yuzdesiz(h) : h))]), [2.3, 0.7, 1.2, 1.5, 2.6, 1.3, 1.4, 1.13], { sz: 12 }));
        }
        ekle("Zamanın dağılımı", "Her görevin kişinin zamanındaki payı (kişi başı toplam %100) · tüm görüşmeler", (s) => {
            const enCok = Math.max(...zamanDag.map((z) => z.oran), 0.01);
            s.cubuk(0.6, 2.0, 7.4, zamanDag.map((z) => [z.ad, Math.round((z.oran / enCok) * 100), yuzdeMetin(z.oran)]), { etiketW: 3.0, satirH: 0.6, sz: 14 });
            s.kart(8.6, 2.0, 4.13, 1.75, `${dk(v.otomasyonSaat)} saat`, "ayda tekrarlayan veri / evrak işi (otomasyon adayı)");
            s.kart(8.6, 4.0, 4.13, 1.75, String(v.yedekRisk), "vekâlet edeni olmayan kritik pozisyon", RENK.amber);
        });
        for (let i = 0; i < nt.isler.length; i += 8) {
            ekle(i ? "Birden fazla birimde yürütülen işler (devam)" : "Birden fazla birimde yürütülen işler",
                `${nt.isler.length} iş en az iki ünvan ve iki bölüm / alt bölümde yapılıyor · ${nt.tartismali.length} tanesinde yapanlardan biri "tanımım dışında" diyor`, (s) =>
                s.tablo(0.6, 1.9, 12.13, ["İş", "Kişi", "Bölüm (alt bölüm)", "Tanımı dışında diyen", "Çalışanların önerdiği sahip"],
                    nt.isler.slice(i, i + 8).map((x) => [{ t: x.ad, b: true }, x.kisiler.length, kisa(x.bolumler.join(", "), 90),
                        x.disari.length ? { t: String(x.disari.length), b: true, renk: RENK.amber } : "-", kisa(x.kadrolar.slice(0, 2).map(raporGizli).join(" / ") || "-", 60)]),
                    [3.2, 0.8, 3.6, 1.6, 2.93], { sz: 12 }), !i);
        }
        ekle("Sorumluluk ve yetki dışı işler", "Kişi sayıları · iş tanımı dışındaki işler (10), yapılmaması gereken işler (5.1), talimat alınan kişiler", (s) => {
            const kartlar = [[`${nt.harici.length} / ${v.n}`, "kişi iş tanımı dışında iş yapıyor", RENK.amber], [String(nt.yapilmamasi.length), "iş, yapan tarafından başka kadronun işi sayılıyor", RENK.amber],
                [`${nt.talimat.length} / ${v.n}`, "kişi amiri dışında 3+ kişiden talimat alıyor", RENK.amber], [String(nt.sahipsiz.length + nt.kontrolsuz.length), "işin sahibi ya da kontrol edeni belirsiz", RENK.kirmizi]];
            kartlar.forEach(([sayi, etiket, renk], i) => s.kart(0.6 + i * 3.08, 1.9, 2.85, 1.6, sayi, etiket, renk));
            s.tablo(0.6, 3.8, 12.13, ["Bölüm", "Kişi", "Tanımı dışında iş yapan", "Yapılmaması gereken iş", "3+ kişiden talimat alan", "Ek yetki isteyen"],
                nt.bolumSatir.slice(0, 7).map((r) => [{ t: r[0], b: true }, ...r.slice(1).map((h, j) => (j && !h ? "-" : h))]), [2.6, 1.0, 2.2, 2.2, 2.2, 1.93], { sz: 12 });
        });
        ekle("İşe alım kriterleri", "Kademe bazında görüşmelerden çıkarılan öneriler", (s) =>
            s.tablo(0.6, 1.9, 12.13, ["Kademe", "Görüşme", "Asgari eğitim", "Deneyim", "Temel yetkinlikler"], kademeSatir.map((r) => [{ t: r[0], b: true }, r[1], r[2], kisa(r[3], 30), kisa(r[4], 80)]), [1.6, 1.0, 1.6, 2.0, 5.9], { sz: 12 }));
        ekle("Eğitim ihtiyaçları", "Temel İSG ve hijyen / sanitasyon işe girişte verildiği için listede yok", (s) => {
            s.cubuk(0.6, 1.95, 6.4, egitimTur, { toplam: v.n, etiketW: 2.6, satirH: 0.55, sz: 12 });
            s.kutu(7.3, 1.9, 5.43, 4.75, RENK.zemin, "roundRect", 4000);
            s.metin(7.55, 2.05, 5.0, 0.4, { t: "Öncelikli konular (kişi)", sz: 14, b: true, renk: RENK.laci, bosluk: 0 });
            s.metin(7.55, 2.55, 5.0, 4.0, v.egitimListe.slice(0, 8).map((x) => ({ t: `${kisa(x.konu, 46)} (${x.kisi})`, sz: 13, madde: true, bosluk: 300 })));
        });
        ekle("Performans yönetimi", "Faaliyet sonuçlarının ölçülme durumu", (s) => {
            s.kart(0.6, 2.0, 3.85, 1.9, `${v.olculmuyor} / ${v.n}`, "kişinin performansı ölçülmüyor", RENK.amber);
            s.kart(4.74, 2.0, 3.85, 1.9, String(v.gostergeYazan), "kişi gösterge tanımlayabildi");
            s.kart(8.88, 2.0, 3.85, 1.9, String(e.hatalar.length), "olası hata (kalite göstergesi adayı)");
            s.metin(0.6, 4.35, 12.1, 2.3, [
                { t: "Panel her kademe için altı boyutta gösterge taslağı üretir: verimlilik, kalite, zamanlılık, uyum, yönetim, güvenlik.", sz: 16, madde: true, bosluk: 900 },
                { t: "Değerlendirme formları Performans sekmesinden Word olarak alınabilir; hedefler birim yöneticileriyle kesinleştirilmelidir.", sz: 16, madde: true }]);
        });
        ekle("Çalışma koşulları", `${v.kazaYuksek} çalışan iş kazası, ${v.meslekYuksek} çalışan meslek hastalığı riskini yüksek görüyor`, (s) => {
            s.metin(0.6, 1.85, 6.0, 0.4, { t: "Ortam koşulları (kişi)", sz: 14, b: true, renk: RENK.laci, bosluk: 0 });
            s.cubuk(0.6, 2.3, 6.2, [...v.faktor.entries()].sort((a, b) => b[1] - a[1]).slice(0, 8), { toplam: v.n, etiketW: 2.4, satirH: 0.53, sz: 12 });
            s.metin(7.1, 1.85, 5.6, 0.4, { t: "İyileştirme talepleri (madde)", sz: 14, b: true, renk: RENK.laci, bosluk: 0 });
            s.cubuk(7.1, 2.3, 5.6, [...v.iyilestirme.entries()].sort((a, b) => b[1] - a[1]).slice(0, 8).map(([c, n]) => [kisa(c, 40), n]), { etiketW: 3.0, satirH: 0.53, sz: 12 });
        });
        ekle("Çalışma iklimi", "Doğrulanmamış beyanlar; İK / etik kurul sürecinde ele alınmalı", (s) => {
            s.kart(0.6, 2.0, 3.8, 1.9, String(v.iklim.filter((x) => x.kategoriler.length).length), "görüşmede en az bir iklim işareti", RENK.amber);
            s.kart(0.6, 4.15, 3.8, 1.9, String(v.iklimYuksek), "görüşmede psikolojik taciz / aşağılama işareti", RENK.kirmizi);
            s.cubuk(4.9, 2.0, 7.8, [...v.iklimKat].sort((a, b) => b[1] - a[1]), { etiketW: 3.6, satirH: 0.58, sz: 13 });
        });
        if (ss.kayitlar.length) {
            ekle("Sosyal sorunlar (4.6.2)", "Çalışma ortamında yaşanan sosyal sorunlar · doğrulanmamış beyanlar; İK / etik kurul sürecinde ele alınmalı", (s) => {
                s.kart(0.6, 2.0, 3.6, 1.9, `${ss.kayitlar.length} / ${v.n}`, "kişi sosyal sorun yazdı", RENK.amber);
                s.metin(0.6, 4.2, 3.6, 0.4, { t: "Bölümlere göre (kişi)", sz: 14, b: true, renk: RENK.laci, bosluk: 0 });
                s.cubuk(0.6, 4.65, 3.6, ss.bolum.slice(0, 5).map(([b, n, t]) => [b, n, `${n} / ${t}`]), { etiketW: 1.6, satirH: 0.42, sz: 11 });
                s.metin(4.7, 1.85, 8.0, 0.4, { t: "Konulara göre (beyan)", sz: 14, b: true, renk: RENK.laci, bosluk: 0 });
                s.cubuk(4.7, 2.3, 8.0, ss.konu.slice(0, 8), { etiketW: 3.8, satirH: 0.52, sz: 13 });
            });
            for (let i = 0; i < ss.kayitlar.length; i += 5) {
                ekle("Sosyal sorunlar: beyanlar" + (i ? " (devam)" : ""), "4.6.2 cevapları (kısaltılmış; tam metin Word raporunda)", (s) =>
                    s.tablo(0.6, 1.9, 12.13, ["Kişi", "Bölüm", "Konu", "4.6.2 cevabı"],
                        ss.kayitlar.slice(i, i + 5).map((x) => [{ t: x.k.ad, b: true }, x.bolum.alt || x.bolum.ana, kisa(x.konular.join(", "), 100), kisa(x.metin, 300)]),
                        [1.9, 1.3, 3.0, 5.93], { sz: 11 }), false);
            }
        }
        ekle("İş memnuniyeti", `Ortalama ${virgul(v.memnuniyet)} / 5 · 1: memnun değil, 5: çok memnun`, (s) => {
            s.cubuk(0.6, 2.1, 8.4, e.memnuniyet.map(([p, n]) => [`${p} puan`, n]), { toplam: e.memnuniyet.reduce((t, [, n]) => t + n, 0), etiketW: 1.6, satirH: 0.75, sz: 16 });
            s.kart(9.4, 2.1, 3.33, 1.9, `${virgul(v.memnuniyet)} / 5`, "ortalama memnuniyet");
            s.kart(9.4, 4.25, 3.33, 1.65, String(v.dusukMemnun), "kişi 1-2 puan verdi", RENK.amber);
        });
        if (v.oneriListe.length) ekle("Çalışanların önerileri", "Temadan söz eden kişi sayısı · 5.10 kurum faaliyetleri, 5.11 performans önerileri", (s) =>
            s.cubuk(0.6, 1.95, 12.1, v.oneriListe.slice(0, 10), { toplam: v.n, etiketW: 4.4, satirH: 0.47, sz: 13 }));
        if (v.engelListe.length) ekle("İyileştirmenin önündeki engeller", "Temadan söz eden kişi sayısı · 5.12 iyileştirmeyi zorlaştıran engeller", (s) =>
            s.cubuk(0.6, 1.95, 12.1, v.engelListe.slice(0, 10), { toplam: v.n, etiketW: 4.4, satirH: 0.47, sz: 13 }));
        ekle("Yöntem ve sınırlılıklar", "", (s) => s.metin(0.7, 1.75, 11.9, 5.0, [
            "Veriler yarı yapılandırılmış iş analizi görüşmelerinden alınmıştır; serbest metin cevaplar anahtar kelimeyle sınıflandırılmıştır.",
            "Görev süreleri çalışan beyanıdır; her görevin kişinin zamanındaki payı (kişi başı toplam %100) esas alınmış, beyan toplamları kapasite ölçüsü olarak yorumlanmamıştır.",
            "Risk değerlendirmesi çalışanın algısıdır; İSG uzmanının değerlendirmesiyle karşılaştırılmalıdır.",
            "Görüşülmeyen çalışanlar kapsama girmez; görüşme sayısı az olan bölümlerde sonuçlar bir iki kişinin cevabına dayanır."
        ].map((t) => ({ t, sz: 16, madde: true, bosluk: 1000 }))));

        // Sayfa numaraları: 1 kapak, 2 içindekiler, sonra içerik, en sonda kapanış
        const toplamNo = tanimlar.length + 3;
        const icerik = tanimlar.map((t, i) => ({ ...t, no: i + 3 }));

        // Kapak: solda lacivert alan ve başlık, sağda logolar
        const kapak = yeniSlayt();
        kapak.kutu(0, 0, 7.9, SUNUM_H, RENK.laci).kutu(7.9, 0, 0.06, SUNUM_H, RENK.ana);
        kapak.metin(0.8, 0.9, 6.6, 0.45, { t: "KILIÇ HOLDİNG", sz: 14, b: true, renk: RENK.vurgu, spc: 300, bosluk: 0 });
        kapak.kutu(0.88, 1.5, 1.0, 0.07, RENK.ana);
        kapak.metin(0.8, 1.7, 6.9, 2.0, [{ t: "İş Analizi", sz: 46, b: true, renk: RENK.beyaz, bosluk: 0 }, { t: "Yönetim Raporu", sz: 46, b: true, renk: RENK.beyaz, bosluk: 0 }]);
        kapak.metin(0.8, 3.75, 6.8, 0.9, [{ t: "Görev tanımı · İşe alım kriterleri · Eğitim ihtiyaçları", sz: 15, renk: RENK.laciMetin, bosluk: 0 },
            { t: "Performans standartları · Çalışma koşulları", sz: 15, renk: RENK.laciMetin, bosluk: 0 }]);
        kapak.metin(0.8, 4.85, 6.6, 1.2, [
            { t: `${v.n} çalışan · ${v.kapsam}`, sz: 16, b: true, renk: RENK.beyaz, bosluk: 200 },
            { t: `Görüşme dönemi ${tarih}`, sz: 13, renk: RENK.laciMetin, bosluk: 200 },
            ...(filtre.length ? [{ t: `Filtre: ${filtre.join(", ")}`, sz: 12, renk: RENK.laciMetin }] : [])]);
        kapak.kutu(0.8, 6.2, 6.3, 0.012, RENK.laciCizgi);
        kapak.metin(0.8, 6.3, 6.6, 0.85, [{ t: "HAZIRLAYAN", sz: 10, b: true, renk: RENK.vurgu, spc: 200, bosluk: 100 }, { t: ctx.hazirlayan, sz: 16, b: true, renk: RENK.beyaz, bosluk: 0 }]);
        kapak.logo(ctx.logolar.kilic, 8.75, 1.05, 3.75, 2.1, "ctr");
        kapak.kutu(9.9, 3.55, 1.45, 0.014, RENK.cizgi);
        kapak.logo(ctx.logolar.agromey, 8.75, 3.9, 3.75, 1.5, "ctr");
        kapak.metin(8.4, 6.25, 4.45, 0.75, [{ t: tarihFormatlaTR(bugun()), sz: 13, b: true, renk: RENK.laci, hiza: "ctr", bosluk: 100 }, { t: "Bulgular çalışan beyanlarına dayanır.", sz: 10, renk: RENK.soluk, hiza: "ctr", bosluk: 0 }]);

        // İçindekiler: bölüm başlıkları ve sayfa numaraları, iki sütun
        const ana = icerik.filter((t) => t.bolum);
        const fihrist = icerikSlayti("İçerik", "", 2, toplamNo, ctx);
        const sutunda = Math.ceil(ana.length / 2);
        ana.forEach((t, i) => {
            const x = i < sutunda ? 0.7 : 6.95, y = 1.75 + (i % sutunda) * Math.min(0.7, 4.9 / sutunda);
            fihrist.kutu(x, y + 0.07, 0.46, 0.46, RENK.laci, "ellipse");
            fihrist.metin(x, y + 0.07, 0.46, 0.46, { t: String(i + 1), sz: 13, b: true, renk: RENK.beyaz, hiza: "ctr", bosluk: 0 }, { dikey: "ctr" });
            fihrist.metin(x + 0.6, y, 4.6, 0.6, { t: t.baslik, sz: 17, renk: RENK.koyu, bosluk: 0 }, { dikey: "ctr" });
            fihrist.metin(x + 5.0, y, 0.75, 0.6, { t: String(t.no), sz: 13, renk: RENK.soluk, hiza: "r", bosluk: 0 }, { dikey: "ctr" });
        });

        // Kapanış: lacivert zemin, sağda beyaz kartta logolar
        const kapanis = yeniSlayt();
        kapanis.kutu(0, 0, SUNUM_W, SUNUM_H, RENK.laci);
        kapanis.kutu(0.88, 1.9, 1.0, 0.07, RENK.ana);
        kapanis.metin(0.8, 2.1, 7.0, 1.0, { t: "Teşekkürler", sz: 46, b: true, renk: RENK.beyaz, bosluk: 0 });
        kapanis.metin(0.8, 3.2, 6.9, 1.6, { t: "Bulgular birim yöneticileriyle birlikte değerlendirilerek görev tanımları, işe alım kriterleri, eğitim planı ve performans hedefleri kesinleştirilecektir.", sz: 16, renk: RENK.laciMetin });
        kapanis.metin(0.8, 5.5, 6.6, 0.85, [{ t: "HAZIRLAYAN", sz: 10, b: true, renk: RENK.vurgu, spc: 200, bosluk: 100 }, { t: ctx.hazirlayan, sz: 16, b: true, renk: RENK.beyaz, bosluk: 0 }]);
        kapanis.kutu(8.5, 1.5, 4.1, 4.5, RENK.beyaz, "roundRect", 6000);
        kapanis.logo(ctx.logolar.kilic, 8.9, 1.8, 3.3, 1.8, "ctr");
        kapanis.kutu(9.85, 3.75, 1.4, 0.014, RENK.cizgi);
        kapanis.logo(ctx.logolar.agromey, 8.9, 4.0, 3.3, 1.6, "ctr");

        const govde = icerik.map((t) => { const s = icerikSlayti(t.baslik, t.alt, t.no, toplamNo, ctx); t.ciz(s); return s; });
        return [kapak, fihrist, ...govde, kapanis];
    }

    // Asgari Office teması (yazı tipleri ve renkler)
    const SUNUM_TEMA = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><a:theme xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main" name="Analiz"><a:themeElements>
        <a:clrScheme name="Analiz"><a:dk1><a:srgbClr val="172033"/></a:dk1><a:lt1><a:srgbClr val="FFFFFF"/></a:lt1><a:dk2><a:srgbClr val="1B2B4B"/></a:dk2><a:lt2><a:srgbClr val="F3F6FB"/></a:lt2>
        <a:accent1><a:srgbClr val="2563EB"/></a:accent1><a:accent2><a:srgbClr val="1B2B4B"/></a:accent2><a:accent3><a:srgbClr val="667085"/></a:accent3><a:accent4><a:srgbClr val="B42318"/></a:accent4>
        <a:accent5><a:srgbClr val="B54708"/></a:accent5><a:accent6><a:srgbClr val="9DB7F5"/></a:accent6><a:hlink><a:srgbClr val="2563EB"/></a:hlink><a:folHlink><a:srgbClr val="1D4ED8"/></a:folHlink></a:clrScheme>
        <a:fontScheme name="Analiz"><a:majorFont><a:latin typeface="Calibri"/><a:ea typeface=""/><a:cs typeface=""/></a:majorFont><a:minorFont><a:latin typeface="Calibri"/><a:ea typeface=""/><a:cs typeface=""/></a:minorFont></a:fontScheme>
        <a:fmtScheme name="Analiz"><a:fillStyleLst><a:solidFill><a:schemeClr val="phClr"/></a:solidFill><a:solidFill><a:schemeClr val="phClr"/></a:solidFill><a:solidFill><a:schemeClr val="phClr"/></a:solidFill></a:fillStyleLst>
        <a:lnStyleLst><a:ln w="6350"><a:solidFill><a:schemeClr val="phClr"/></a:solidFill></a:ln><a:ln w="12700"><a:solidFill><a:schemeClr val="phClr"/></a:solidFill></a:ln><a:ln w="19050"><a:solidFill><a:schemeClr val="phClr"/></a:solidFill></a:ln></a:lnStyleLst>
        <a:effectStyleLst><a:effectStyle><a:effectLst/></a:effectStyle><a:effectStyle><a:effectLst/></a:effectStyle><a:effectStyle><a:effectLst/></a:effectStyle></a:effectStyleLst>
        <a:bgFillStyleLst><a:solidFill><a:schemeClr val="phClr"/></a:solidFill><a:solidFill><a:schemeClr val="phClr"/></a:solidFill><a:solidFill><a:schemeClr val="phClr"/></a:solidFill></a:bgFillStyleLst></a:fmtScheme>
        </a:themeElements></a:theme>`;

    function sunumDosyasi(slaytlar, ctx) {
        const zip = new PizZip();
        const ust = '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>';
        const REL = "http://schemas.openxmlformats.org/officeDocument/2006/relationships";
        const CT = "application/vnd.openxmlformats-officedocument.presentationml";
        const medya = (logo) => `logo-${logo.ad}.${logo.ext}`;
        Object.values(ctx.logolar).filter((l) => !l.yok).forEach((l) => zip.file(`ppt/media/${medya(l)}`, l.veri, { base64: true }));
        zip.file("[Content_Types].xml", `${ust}<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">
            <Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/>
            <Default Extension="jpeg" ContentType="image/jpeg"/><Default Extension="png" ContentType="image/png"/>
            <Override PartName="/ppt/presentation.xml" ContentType="${CT}.presentation.main+xml"/>
            <Override PartName="/ppt/slideMasters/slideMaster1.xml" ContentType="${CT}.slideMaster+xml"/>
            <Override PartName="/ppt/slideLayouts/slideLayout1.xml" ContentType="${CT}.slideLayout+xml"/>
            <Override PartName="/ppt/theme/theme1.xml" ContentType="application/vnd.openxmlformats-officedocument.theme+xml"/>
            <Override PartName="/ppt/presProps.xml" ContentType="${CT}.presProps+xml"/><Override PartName="/ppt/viewProps.xml" ContentType="${CT}.viewProps+xml"/>
            <Override PartName="/ppt/tableStyles.xml" ContentType="${CT}.tableStyles+xml"/>
            <Override PartName="/docProps/core.xml" ContentType="application/vnd.openxmlformats-package.core-properties+xml"/>
            ${slaytlar.map((_, i) => `<Override PartName="/ppt/slides/slide${i + 1}.xml" ContentType="${CT}.slide+xml"/>`).join("")}</Types>`);
        zip.file("_rels/.rels", `${ust}<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
            <Relationship Id="rId1" Type="${REL}/officeDocument" Target="ppt/presentation.xml"/>
            <Relationship Id="rId2" Type="http://schemas.openxmlformats.org/package/2006/relationships/metadata/core-properties" Target="docProps/core.xml"/></Relationships>`);
        zip.file("docProps/core.xml", `${ust}<cp:coreProperties xmlns:cp="http://schemas.openxmlformats.org/package/2006/metadata/core-properties" xmlns:dc="http://purl.org/dc/elements/1.1/" xmlns:dcterms="http://purl.org/dc/terms/" xmlns:xsi="http://www.w3.org/2001/XMLSchema-instance">
            <dc:title>Kılıç Holding İş Analizi Yönetim Raporu</dc:title><dc:creator>${xs(ctx.hazirlayan)}</dc:creator><dcterms:created xsi:type="dcterms:W3CDTF">${new Date().toISOString().slice(0, 19)}Z</dcterms:created></cp:coreProperties>`);
        zip.file("ppt/presentation.xml", `${ust}<p:presentation ${NS} saveSubsetFonts="1"><p:sldMasterIdLst><p:sldMasterId id="2147483648" r:id="rId1"/></p:sldMasterIdLst>
            <p:sldIdLst>${slaytlar.map((_, i) => `<p:sldId id="${256 + i}" r:id="rId${i + 10}"/>`).join("")}</p:sldIdLst>
            <p:sldSz cx="${emu(SUNUM_W)}" cy="${emu(SUNUM_H)}"/><p:notesSz cx="6858000" cy="9144000"/></p:presentation>`);
        zip.file("ppt/_rels/presentation.xml.rels", `${ust}<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
            <Relationship Id="rId1" Type="${REL}/slideMaster" Target="slideMasters/slideMaster1.xml"/><Relationship Id="rId2" Type="${REL}/theme" Target="theme/theme1.xml"/>
            <Relationship Id="rId3" Type="${REL}/presProps" Target="presProps.xml"/><Relationship Id="rId4" Type="${REL}/viewProps" Target="viewProps.xml"/>
            <Relationship Id="rId5" Type="${REL}/tableStyles" Target="tableStyles.xml"/>
            ${slaytlar.map((_, i) => `<Relationship Id="rId${i + 10}" Type="${REL}/slide" Target="slides/slide${i + 1}.xml"/>`).join("")}</Relationships>`);
        zip.file("ppt/presProps.xml", `${ust}<p:presentationPr ${NS}/>`);
        zip.file("ppt/viewProps.xml", `${ust}<p:viewPr ${NS}><p:normalViewPr><p:restoredLeft sz="15620"/><p:restoredTop sz="94660"/></p:normalViewPr><p:gridSpacing cx="76200" cy="76200"/></p:viewPr>`);
        zip.file("ppt/tableStyles.xml", `${ust}<a:tblStyleLst xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main" def="{5C22544A-7EE6-4342-B048-85BDC9FD1C3A}"/>`);
        zip.file("ppt/theme/theme1.xml", SUNUM_TEMA);
        zip.file("ppt/slideMasters/slideMaster1.xml", `${ust}<p:sldMaster ${NS}><p:cSld><p:bg><p:bgRef idx="1001"><a:schemeClr val="bg1"/></p:bgRef></p:bg><p:spTree>${GRUP}</p:spTree></p:cSld>
            <p:clrMap bg1="lt1" tx1="dk1" bg2="lt2" tx2="dk2" accent1="accent1" accent2="accent2" accent3="accent3" accent4="accent4" accent5="accent5" accent6="accent6" hlink="hlink" folHlink="folHlink"/>
            <p:sldLayoutIdLst><p:sldLayoutId id="2147483649" r:id="rId1"/></p:sldLayoutIdLst>
            <p:txStyles><p:titleStyle><a:lvl1pPr><a:defRPr sz="3200"/></a:lvl1pPr></p:titleStyle><p:bodyStyle><a:lvl1pPr><a:defRPr sz="1800"/></a:lvl1pPr></p:bodyStyle><p:otherStyle><a:lvl1pPr><a:defRPr sz="1800"/></a:lvl1pPr></p:otherStyle></p:txStyles></p:sldMaster>`);
        zip.file("ppt/slideMasters/_rels/slideMaster1.xml.rels", `${ust}<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
            <Relationship Id="rId1" Type="${REL}/slideLayout" Target="../slideLayouts/slideLayout1.xml"/><Relationship Id="rId2" Type="${REL}/theme" Target="../theme/theme1.xml"/></Relationships>`);
        zip.file("ppt/slideLayouts/slideLayout1.xml", `${ust}<p:sldLayout ${NS} type="blank" preserve="1"><p:cSld name="Boş"><p:spTree>${GRUP}</p:spTree></p:cSld><p:clrMapOvr><a:masterClrMapping/></p:clrMapOvr></p:sldLayout>`);
        zip.file("ppt/slideLayouts/_rels/slideLayout1.xml.rels", `${ust}<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
            <Relationship Id="rId1" Type="${REL}/slideMaster" Target="../slideMasters/slideMaster1.xml"/></Relationships>`);
        slaytlar.forEach((s, i) => {
            zip.file(`ppt/slides/slide${i + 1}.xml`, s.xml());
            zip.file(`ppt/slides/_rels/slide${i + 1}.xml.rels`, `${ust}<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
                <Relationship Id="rId1" Type="${REL}/slideLayout" Target="../slideLayouts/slideLayout1.xml"/>
                ${s.resimler.map((l, j) => `<Relationship Id="rId${j + 2}" Type="${REL}/image" Target="../media/${medya(l)}"/>`).join("")}</Relationships>`);
        });
        return zip.generate({ type: "blob", mimeType: `${CT}.presentation`, compression: "DEFLATE" });
    }

    async function sunumIndir() {
        const liste = filtreliKayitlar();
        if (!liste.length) return;
        const logolar = Object.fromEntries(await Promise.all(SUNUM_LOGOLARI.map(async (t) => [t.ad, await sunumLogosu(t)])));
        const ctx = { logolar, hazirlayan: sunumHazirlayan() };
        const slaytlar = sunumSlaytlari(liste, ctx);
        saveAs(sunumDosyasi(slaytlar, ctx), `yonetim-raporu-sunum-${bugun()}.pptx`);
        const eksik = SUNUM_LOGOLARI.filter((t) => logolar[t.ad].yok).map((t) => t.baslik);
        mesajGoster(`${slaytlar.length} slaytlık sunum indirildi (filtreler uygulandı).${eksik.length ? ` ${eksik.join(", ")} logosu yüklenmediği için adı yazıyla kondu; Sunum ayarlarından ekleyebilirsiniz.` : ""}`);
    }

    async function sunumLogoSec(girdi) {
        const dosya = girdi.files?.[0];
        girdi.value = "";
        if (!dosya) return;
        if (!/^image\/(png|jpeg)$/.test(dosya.type)) { alert("Logo PNG ya da JPG olmalı."); return; }
        if (dosya.size > 600 * 1024) { alert("Logo en çok 600 KB olabilir."); return; }
        const a = sunumAyari();
        a.logolar = { ...(a.logolar || {}), [girdi.dataset.sunumLogo]: await dataUrlOku(dosya) };
        durum.sunumAyarAcik = true;
        if (sunumAyarYaz(a)) ciz();
    }

    function raporAnalizi(liste) {
        return {
            html: `<div class="admin-tanim-arac">
                    <button type="button" class="button primary small" data-rapor-word>Word indir</button>
                    <button type="button" class="button ghost small" data-rapor-yazdir>Yazdır / PDF</button>
                    <button type="button" class="button ghost small" data-rapor-pptx>PowerPoint indir</button>
                    <span class="admin-not">Filtreler rapora uygulanır; bir bölüm seçerek bölüm raporu alabilirsiniz. Vardiyalar amir adıyla anılır.</span>
                </div>
                ${sunumAyarHtml()}
                ${yonetimRaporuHtml(liste)}`,
            csv: null
        };
    }

    function raporWordIndir() {
        const belge = document.getElementById("raporBelge");
        if (belge) wordBelgesiIndir(belge.innerHTML, `yonetim-raporu-${bugun()}.doc`, "İş Analizi Yönetim Raporu");
    }

    function raporYazdir() {
        const belge = document.getElementById("raporBelge");
        if (!belge) return;
        const pencere = window.open("", "_blank");
        if (!pencere) { alert("Yazdırma penceresi açılamadı (açılır pencere engeli)."); return; }
        pencere.document.write(`<!doctype html><html lang="tr"><head><meta charset="utf-8"><title>yonetim-raporu-${bugun()}</title>
            <style>body{font-family:Arial,sans-serif;font-size:10.5pt;margin:24px}h1{font-size:18pt}h2{font-size:13pt;color:#1d4ed8;margin-top:18pt}
            table{border-collapse:collapse;width:100%;margin:6pt 0}th,td{border:1px solid #999;padding:3px 6px;vertical-align:top;text-align:left}.admin-not{color:#666;font-size:9pt}</style>
            </head><body>${belge.innerHTML}</body></html>`);
        pencere.document.close();
        pencere.focus();
        pencere.print();
    }

    // =====================================================================
    // Organizasyon yapısı: hangi birim departman, hangi bölüm hangi departmana bağlı.
    // Ad Eşleme sözlüğünde (_yapi) saklanır. Kayıt kontrolü yer değiştirmiş ya da
    // tutarsız bölüm / departman cevaplarını bulur ve panel düzeltmesi olarak uygular.
    // =====================================================================
    const birimKey = (ad) => kucuk(String(ad ?? "").replace(/\s+/g, " ").trim());

    // Kayıtlarda geçen birimler (standart adlarıyla) ve hangi alanda, hangi eşle yazıldıkları
    function birimleriTopla() {
        const m = new Map();
        const al = (ad) => {
            const key = birimKey(ad);
            if (!m.has(key)) m.set(key, { key, ad, bolum: 0, departman: 0, ustler: new Map(), altlar: new Map() });
            return m.get(key);
        };
        kayitlar.forEach((k) => {
            const b = grupDegeri(k, "bolum"), d = grupDegeri(k, "departman");
            if (b) {
                const x = al(b);
                x.bolum++;
                if (d && birimKey(d) !== x.key) x.ustler.set(d, (x.ustler.get(d) || 0) + 1);
            }
            if (d) {
                const x = al(d);
                x.departman++;
                if (b && birimKey(b) !== x.key) x.altlar.set(b, (x.altlar.get(b) || 0) + 1);
            }
        });
        return m;
    }

    // Genelde departman olan ana birim adları (Türkçe karaktersiz, küçük harf)
    const ANA_BIRIMLER = new Set(["uretim", "kalite", "insan kaynaklari", "muhasebe", "finans", "mali isler", "idari isler", "satin alma", "satinalma",
        "lojistik", "planlama", "bilgi islem", "ar ge", "satis", "pazarlama", "ihracat", "bakim", "teknik"]);
    const normalAd = (ad) => siklikNormal(ad).replace(/[^a-z0-9]+/g, " ").trim();

    // Öneri: (1) bilinen ana birim adı departmandır; (2) bir departman adıyla başlayıp devam eden birim
    // ("Kalite Kontrol") o departmanın bölümüdür; (3) diğerlerinde en az iki farklı alt birimle yazılan ya da
    // hiç başka üstle yazılmayan birim departmandır. Bölümün üstü, onunla en sık yazılan departmandır.
    function yapiOnerisi() {
        const birimler = birimleriTopla();
        const tur = new Map();
        const onEk = new Map();
        birimler.forEach((x) => { if (ANA_BIRIMLER.has(normalAd(x.ad))) tur.set(x.key, "departman"); });
        birimler.forEach((x) => {
            if (tur.has(x.key)) return;
            const n = normalAd(x.ad);
            const ana = [...birimler.values()].find((y) => tur.get(y.key) === "departman" && n.startsWith(`${normalAd(y.ad)} `));
            if (ana) { tur.set(x.key, "bolum"); onEk.set(x.key, ana.ad); }
        });
        birimler.forEach((x) => { if (!tur.has(x.key)) tur.set(x.key, x.altlar.size >= 2 || !x.ustler.size ? "departman" : "bolum"); });
        const oneriler = new Map();
        birimler.forEach((x) => {
            let ust = onEk.get(x.key) || "";
            if (tur.get(x.key) === "bolum" && !ust) {
                const adaylar = [...x.ustler.entries()].filter(([d]) => tur.get(birimKey(d)) === "departman").sort((a, b) => b[1] - a[1]);
                const ters = [...x.altlar.entries()].filter(([b]) => tur.get(birimKey(b)) === "departman").sort((a, b) => b[1] - a[1]);
                ust = adaylar[0]?.[0] || ters[0]?.[0] || "";
            }
            oneriler.set(x.key, { tur: tur.get(x.key), ust });
        });
        return { birimler, oneriler };
    }

    // Etkin yapı: kullanıcının tanımı, yoksa öneri
    function etkinYapi() {
        const { birimler, oneriler } = yapiOnerisi();
        const tanim = sozluk._yapi || {};
        const bilgi = (ad) => {
            const key = birimKey(ad);
            const t = tanim[key];
            const o = oneriler.get(key) || { tur: "departman", ust: "" };
            return { tur: t?.tur || o.tur, ust: t?.tur ? (t.tur === "bolum" ? t.ust || "" : "") : o.ust, elle: !!t };
        };
        return { birimler, oneriler, bilgi };
    }

    // Yapıdaki departmanlar: kayıtlarda departman tipindekiler + yalnızca "bağlı olduğu departman" olarak yazılanlar ("İdari İşler")
    function yapiDepartmanlari(birimler, bilgi) {
        const m = new Map();
        birimler.forEach((x) => { if (bilgi(x.ad).tur === "departman") m.set(x.key, x.ad); });
        birimler.forEach((x) => { const u = bilgi(x.ad).ust; if (bilgi(x.ad).tur === "bolum" && u && !m.has(birimKey(u))) m.set(birimKey(u), u); });
        return [...m.values()].sort(karsilastir);
    }

    // Bir kişinin bölüm / departman cevabının yapıya göre durumu ve önerilen değerler
    function birimKontrolu(k, yapiBilgi, birimler) {
        const b = grupDegeri(k, "bolum"), d = grupDegeri(k, "departman");
        // Yapıda bu birime bağlı bir bölüm tanımlı mı
        const altVar = (ad) => [...birimler.values()].some((y) => yapiBilgi(y.ad).tur === "bolum" && birimKey(yapiBilgi(y.ad).ust) === birimKey(ad));
        const sonuc = (durumAdi, tur, yeniB, yeniD) => ({ b, d, durum: durumAdi, tur, yeniB: yeniB ?? b, yeniD: yeniD ?? d });
        if (!b && !d) return sonuc("Bölüm ve departman boş", "eksik", "", "");
        const bt = b ? yapiBilgi(b) : null, dt = d ? yapiBilgi(d) : null;
        if (!b) return dt.tur === "bolum" ? sonuc("Departmana bölüm yazılmış, bölüm boş", "hata", d, dt.ust || "") : sonuc("Bölüm boş", "eksik", altVar(d) ? "" : d, d);
        if (bt.tur === "bolum") {
            const beklenen = bt.ust || d;
            if (!d) return sonuc("Departman boş", "eksik", b, beklenen);
            if (birimKey(d) === birimKey(beklenen)) return sonuc("Uygun", "tamam");
            if (dt.tur === "bolum") return sonuc("İki alana da bölüm yazılmış", "hata", b, beklenen);
            return sonuc(`Departman, bölümün bağlı olduğu "${beklenen}" değil`, "hata", b, beklenen);
        }
        // Bölüm alanında departman tipi bir birim var
        if (d && dt.tur === "bolum") return sonuc("Bölüm ve departman yer değiştirmiş", "hata", d, dt.ust || b);
        if (!d || birimKey(d) === birimKey(b)) {
            return altVar(b) ? sonuc(`Bölüm yerine üst birim yazılmış ("${b}" altında bölümler var)`, "uyari", "", b) : sonuc("Uygun (alt birimi yok)", "tamam", b, b);
        }
        return sonuc("İki alana da departman yazılmış", "uyari", b, d);
    }

    // Seçilen alanları panel düzeltmesi olarak yazılacak depo kaydı (özgün cevaplar saklanır)
    function alanDuzeltmesi(k, degerler, tarih) {
        const yeni = { ...k.cevaplar };
        let yeniDurum = k.durum;
        const degisen = [];
        const durumAdi = (d) => (d === "tamamlandi" ? "Tamamlandı" : "Taslak");
        Object.entries(degerler).forEach(([alan, deger]) => {
            if (alan === "durum") {
                const d = deger === "tamamlandi" ? "tamamlandi" : "taslak";
                if (d === k.durum) return;
                yeniDurum = d;
                degisen.push({ alan, etiket: "Kayıt durumu", eski: durumAdi(k.durum), yeni: durumAdi(d), tarih });
                return;
            }
            const soru = SORULAR.find((s) => s.id === alan);
            const eski = String(k.cevaplar[alan] ?? "").trim();
            const temiz = String(deger ?? "").replace(/\s+/g, " ").trim();
            if (eski === temiz) return;
            yeni[alan] = temiz;
            degisen.push({ alan, etiket: kisaEtiket(soru), eski: metinKisalt(eski), yeni: metinKisalt(temiz), tarih });
        });
        if (!degisen.length) return null;
        return {
            ...depoKaydi(k),
            orijinal: k.orijinal || kopya(k.cevaplar),
            orijinalTarih: k.orijinal ? k.orijinalTarih : k.guncellenmeTarihi,
            orijinalDurum: k.orijinal ? (k.orijinalDurum ?? k.durum) : k.durum,
            durum: yeniDurum,
            cevaplar: yeni,
            guncellenmeTarihi: tarih,
            duzeltmeler: [...(k.duzeltmeler || []), ...degisen]
        };
    }

    const birimDuzeltmeleriniUygula = (liste) =>
        kayitlariDuzelt(liste.map(({ k, bolum, departman }) => ({ k, degerler: { bolum, departman } })), "bölüm / departman cevabı");

    // ---- tabloda (toplu) düzenleme ----
    // Kişiler tablosu düzenlenebilir hale gelir; değişiklikler "Kaydet" ile panel düzeltmesi olarak yazılır.
    // Kaydedilmemiş değerler durum.duzenTaslak'ta tutulur (filtre / sıralama değişse de kaybolmaz).
    const DUZEN_ALANLARI = [
        { id: "personel_ismi", ad: "Personel" }, { id: "unvan_pozisyon", ad: "Ünvan" }, { id: "bolum", ad: "Bölüm" }, { id: "departman", ad: "Departman" },
        { id: "gorusmeci", ad: "Görüşmeci" }, { id: "vardiya", ad: "Vardiya" },
        { id: "haftalik_gun", ad: "Haftalık gün", secenekler: [["", "-"], ["5", "5"], ["6", "6"]] },
        { id: "durum", ad: "Durum", secenekler: [["taslak", "Taslak"], ["tamamlandi", "Tamamlandı"]] }
    ];
    const kayitDegeri = (k, alan) => (alan === "durum" ? k.durum : String(k.cevaplar[alan] ?? "").trim());
    const taslakDegeri = (k, alan) => (durum.duzenTaslak[k.id] && alan in durum.duzenTaslak[k.id] ? durum.duzenTaslak[k.id][alan] : kayitDegeri(k, alan));
    const taslakSayisi = () => Object.values(durum.duzenTaslak).reduce((t, x) => t + Object.keys(x).length, 0);

    function taslakAyarla(id, alan, deger) {
        const k = kayitlar.find((x) => x.id === id);
        if (!k) return;
        const temiz = String(deger ?? "").replace(/\s+/g, " ").trim();
        const t = { ...(durum.duzenTaslak[id] || {}) };
        if (temiz === kayitDegeri(k, alan)) delete t[alan]; else t[alan] = temiz;
        if (Object.keys(t).length) durum.duzenTaslak[id] = t; else delete durum.duzenTaslak[id];
    }

    function duzenAraciniGuncelle() {
        const n = taslakSayisi();
        $("duzenKaydetBtn").textContent = n ? `Kaydet (${n} değişiklik)` : "Kaydet";
        $("duzenKaydetBtn").disabled = !n;
        $("duzenSeciliSayac").textContent = `${durum.duzenSecili.size} satır seçili`;
    }

    function kisiDuzenTablosuCiz(liste) {
        const siraliListe = siraliKisiler(liste);
        const oneri = (alan) => [...new Set(kayitlar.map((k) => kayitDegeri(k, alan)).filter(Boolean))].sort(karsilastir);
        const listeler = DUZEN_ALANLARI.filter((a) => !a.secenekler).map((a) =>
            `<datalist id="duzenListe-${a.id}">${oneri(a.id).map((v) => `<option value="${esc(v)}"></option>`).join("")}</datalist>`).join("");
        const hepsiSecili = siraliListe.length && siraliListe.every((k) => durum.duzenSecili.has(k.id));
        const hucre = (k, a) => {
            const v = taslakDegeri(k, a.id);
            const degisti = durum.duzenTaslak[k.id] && a.id in durum.duzenTaslak[k.id];
            const ortak = `data-duzen-alan="${a.id}" data-duzen-id="${esc(k.id)}" aria-label="${esc(k.ad)} ${esc(a.ad)}" title="${degisti ? `Önceki: ${esc(kayitDegeri(k, a.id) || "boş")}` : ""}"`;
            const sinif = `input${degisti ? " admin-degisti" : ""}`;
            if (a.secenekler) {
                return `<select class="${sinif}" ${ortak}>${a.secenekler.map(([d, ad]) => `<option value="${esc(d)}" ${d === v ? "selected" : ""}>${esc(ad)}</option>`).join("")}</select>`;
            }
            return `<input class="${sinif}" ${ortak} list="duzenListe-${a.id}" value="${esc(v)}">`;
        };
        $("kisiTablo").innerHTML = `<thead><tr><th><input type="checkbox" data-duzen-hepsi ${hepsiSecili ? "checked" : ""} aria-label="Tümünü seç"></th>
                ${DUZEN_ALANLARI.map((a) => `<th>${esc(a.ad)}</th>`).join("")}</tr></thead>
            <tbody>${siraliListe.length ? siraliListe.map((k) => `<tr data-duzen-satir="${esc(k.id)}">
                <td><input type="checkbox" data-duzen-sec="${esc(k.id)}" ${durum.duzenSecili.has(k.id) ? "checked" : ""} aria-label="${esc(k.ad)} seç"></td>
                ${DUZEN_ALANLARI.map((a) => `<td>${hucre(k, a)}</td>`).join("")}</tr>`).join("")
                : `<tr><td colspan="${DUZEN_ALANLARI.length + 1}" class="admin-bos-satir">Filtrelere uyan kişi yok.</td></tr>`}</tbody>
            ${listeler}`;
        duzenAraciniGuncelle();
    }

    function tabloDuzenModu(acik) {
        if (!acik && taslakSayisi() && !confirm(`${taslakSayisi()} kaydedilmemiş değişiklik silinsin mi?`)) return;
        durum.tabloDuzen = acik;
        if (!acik) { durum.duzenTaslak = {}; durum.duzenSecili = new Set(); }
        $("tabloDuzenArac").classList.toggle("hidden", !acik);
        $("tabloDuzenBtn").classList.toggle("hidden", acik);
        ciz();
    }

    // Birden çok kayda düzeltme yazar (panel düzeltmesi: özgün cevaplar saklanır, geri alınabilir)
    async function kayitlariDuzelt(liste, mesaj) {
        const tarih = new Date().toISOString();
        const depolar = liste.map(({ k, degerler }) => alanDuzeltmesi(k, degerler, tarih)).filter(Boolean);
        if (!depolar.length) { mesajGoster("Değişiklik yok."); return 0; }
        const harita = new Map(depolar.map((d) => [d.id, d]));
        kayitlar = kayitlar.map((x) => (harita.has(x.id) ? turet(harita.get(x.id)) : x));
        egitimOnbellek = new WeakMap();
        if (dbKullanilabilir) {
            try { await dbYaz(depolar); } catch (e) { dbKullanilabilir = false; mesajGoster("Tarayıcı deposuna yazılamadı; düzeltmeler sayfa kapanınca silinir.", true); }
        }
        mesajGoster(`${depolar.length} kişinin ${mesaj} düzeltildi. Kişi detayında "Tümünü geri al" ile geri alınabilir; düzeltilmiş JSON "Düzeltilenleri indir" ile alınır.`);
        ciz();
        return depolar.length;
    }

    async function tabloDuzenKaydet() {
        const liste = Object.entries(durum.duzenTaslak).map(([id, degerler]) => ({ k: kayitlar.find((x) => x.id === id), degerler })).filter((x) => x.k);
        if (!liste.length) return;
        if (!confirm(`${liste.length} kişide ${taslakSayisi()} değişiklik kaydedilsin mi? (Kişi detayından geri alınabilir.)`)) return;
        durum.duzenTaslak = {};
        durum.duzenSecili = new Set();
        durum.tabloDuzen = false;
        $("tabloDuzenArac").classList.add("hidden");
        $("tabloDuzenBtn").classList.remove("hidden");
        await kayitlariDuzelt(liste, "cevabı tabloda");
    }


    function orgYapi(liste) {
        void liste;
        const { birimler, oneriler, bilgi } = etkinYapi();
        const satirlar = [...birimler.values()].sort((a, b) => (bilgi(a.ad).tur === "departman" ? 0 : 1) - (bilgi(b.ad).tur === "departman" ? 0 : 1)
            || karsilastir(bilgi(a.ad).ust || a.ad, bilgi(b.ad).ust || b.ad) || karsilastir(a.ad, b.ad));
        const departmanlar = yapiDepartmanlari(birimler, bilgi);
        const agac = departmanlar.map((d) => {
            const altlar = satirlar.filter((x) => bilgi(x.ad).tur === "bolum" && birimKey(bilgi(x.ad).ust) === birimKey(d)).map((x) => x.ad);
            return `<li><strong>${esc(d)}</strong>${altlar.length ? `: ${altlar.map(esc).join(", ")}` : ` <span class="admin-not">(alt bölüm yok)</span>`}</li>`;
        }).join("");
        const sahipsiz = satirlar.filter((x) => bilgi(x.ad).tur === "bolum" && !bilgi(x.ad).ust).map((x) => x.ad);
        const tablo = satirlar.map((x) => {
            const b = bilgi(x.ad), o = oneriler.get(x.key);
            return `<tr${b.elle ? ' class="admin-sozluk-elle"' : ""}>
                <td><strong>${esc(x.ad)}</strong></td>
                <td class="admin-sayi">${x.bolum || "-"}</td><td class="admin-sayi">${x.departman || "-"}</td>
                <td><select class="input" data-yapi-tur="${esc(x.key)}" aria-label="${esc(x.ad)} türü">
                    <option value="departman" ${b.tur === "departman" ? "selected" : ""}>Departman (ana birim)</option>
                    <option value="bolum" ${b.tur === "bolum" ? "selected" : ""}>Bölüm (alt birim)</option></select></td>
                <td>${b.tur === "bolum" ? `<input class="input" list="yapiDepartmanlar" data-yapi-ust="${esc(x.key)}" value="${esc(b.ust)}" placeholder="Bağlı departman" aria-label="${esc(x.ad)} bağlı olduğu departman">` : `<span class="admin-not">-</span>`}</td>
                <td class="admin-not">${o.tur === "departman" ? "departman" : `bölüm${o.ust ? ` → ${esc(o.ust)}` : ""}`}${b.elle ? " · elle tanımlı" : ""}</td>
            </tr>`;
        }).join("");
        return {
            html: `<p class="admin-not">Kayıtlarda geçen her birim için türü ve bölümlerin bağlı olduğu departmanı belirleyin. Panel cevaplardan bir öneri çıkarır
                    (iki farklı alt birimle yazılan birim departmandır; bölümün departmanı, onunla en sık yazılan departmandır). Değiştirdiğiniz satır mavi çizgiyle işaretlenir.
                    Yapı Ad Eşleme sözlüğüyle birlikte saklanır ve "Sözlüğü indir" ile yedeklenir. Birim yazımlarını önce Ad Eşleme sekmesinde birleştirin.</p>
                <div class="admin-tanim-arac">
                    <button type="button" class="button secondary small" data-yapi-onerileri>Önerileri yapıya kaydet</button>
                    <button type="button" class="button ghost small" data-yapi-sifirla>Yapıyı sıfırla</button>
                </div>
                ${altBaslik("Yapı", `${departmanlar.length} departman, ${satirlar.filter((x) => bilgi(x.ad).tur === "bolum").length} bölüm`)}
                <ul class="admin-yapi-agac">${agac}</ul>
                ${sahipsiz.length ? `<p class="admin-mesaj uyari">Bağlı departmanı belirsiz bölümler: ${esc(sahipsiz.join(", "))}.</p>` : ""}
                <datalist id="yapiDepartmanlar">${departmanlar.map((d) => `<option value="${esc(d)}"></option>`).join("")}</datalist>
                ${altBaslik("Birimler")}
                <div class="table-wrap admin-tablo-sar"><table class="answer-table admin-tablo admin-sozluk-tablo">
                    <thead><tr><th>Birim</th><th>Bölüm olarak (kişi)</th><th>Departman olarak (kişi)</th><th>Türü</th><th>Bağlı olduğu departman</th><th>Panel önerisi</th></tr></thead>
                    <tbody>${tablo || `<tr><td colspan="6" class="admin-bos-satir">Bölüm / departman cevabı yok.</td></tr>`}</tbody></table></div>`,
            csv: csvVerisi(["Birim", "Türü", "Bağlı olduğu departman"], satirlar.map((x) => [x.ad, bilgi(x.ad).tur === "departman" ? "Departman" : "Bölüm", bilgi(x.ad).ust || ""]))
        };
    }

    function orgKontrol(liste) {
        const { birimler, bilgi } = etkinYapi();
        const tum = siraliKisiler(liste).map((k) => ({ k, x: birimKontrolu(k, bilgi, birimler) }));
        const gosterilen = durum.orgSorunlu ? tum.filter(({ x }) => x.tur !== "tamam") : tum;
        const uygulanabilir = tum.filter(({ x }) => x.tur !== "tamam" && x.yeniB && x.yeniD && (birimKey(x.yeniB) !== birimKey(x.b) || birimKey(x.yeniD) !== birimKey(x.d)));
        const sayi = (t) => tum.filter(({ x }) => x.tur === t).length;
        const departmanlar = yapiDepartmanlari(birimler, bilgi);
        const bolumler = [...birimler.values()].filter((b) => bilgi(b.ad).tur === "bolum").map((b) => b.ad).sort(karsilastir);
        const etiket = { hata: "kirmizi", uyari: "", eksik: "", tamam: "yesil" };
        const basliklar = ["Kişi", "Ünvan", "Formdaki bölüm", "Formdaki departman", "Durum", "Yeni bölüm", "Yeni departman", ""];
        const satirHtml = tum.length ? gosterilen.map(({ k, x }) => `<tr data-org-satir="${esc(k.id)}">
                <td>${kisiHucre(k).h}</td><td>${esc(alanDegeri(k, "unvan_pozisyon") || "-")}</td>
                <td>${esc(String(k.cevaplar.bolum ?? "").trim() || "-")}</td><td>${esc(String(k.cevaplar.departman ?? "").trim() || "-")}</td>
                <td>${etiketHucre(x.durum, etiket[x.tur]).h}</td>
                <td><input class="input" list="orgBolumler" data-org-bolum value="${esc(x.yeniB)}" placeholder="Bölüm seçin" aria-label="${esc(k.ad)} yeni bölüm"></td>
                <td><input class="input" list="orgDepartmanlar" data-org-departman value="${esc(x.yeniD)}" aria-label="${esc(k.ad)} yeni departman"></td>
                <td><button type="button" class="button secondary small" data-org-uygula="${esc(k.id)}">Uygula</button></td>
            </tr>`).join("") : "";
        return {
            html: `<div class="admin-vurgu-kutu">${tum.length} kişiden <strong>${sayi("hata")}</strong> kayıtta hata (yer değiştirmiş ya da yanlış departman),
                    <strong>${sayi("uyari")}</strong> kayıtta uyarı (bölüm yerine üst birim yazılmış), <strong>${sayi("eksik")}</strong> kayıtta eksik var.</div>
                <p class="admin-not">Öneriler Yapı görünümündeki tanıma göre çıkar. "Yeni bölüm / departman" alanlarını düzenleyip satırı uygulayın ya da tamamlanmış önerilerin hepsini
                    birden uygulayın. Düzeltme kaydın panel kopyasına yazılır, kişi detayında listelenir ve geri alınabilir; özgün JSON dosyası değişmez.</p>
                <div class="admin-tanim-arac">
                    <button type="button" class="admin-cip-btn${durum.orgSorunlu ? " secili" : ""}" data-org-sorunlu>Yalnızca sorunlu kayıtlar</button>
                    <button type="button" class="button primary small" data-org-toplu ${uygulanabilir.length && sozluk._yapi ? "" : "disabled"}>Tamamlanmış ${uygulanabilir.length} öneriyi uygula</button>
                </div>
                ${sozluk._yapi ? "" : `<p class="admin-mesaj uyari">Yapı henüz onaylanmadı: öneriler panelin tahminine dayanıyor. Önce "1. Yapı" görünümünü kontrol edip
                    "Önerileri yapıya kaydet" deyin ya da birimleri düzenleyin; toplu uygulama ondan sonra açılır. Tek satır uygulama her zaman kullanılabilir.</p>`}
                <datalist id="orgBolumler">${bolumler.map((b) => `<option value="${esc(b)}"></option>`).join("")}</datalist>
                <datalist id="orgDepartmanlar">${departmanlar.map((d) => `<option value="${esc(d)}"></option>`).join("")}</datalist>
                <div class="table-wrap admin-tablo-sar"><table class="answer-table admin-tablo admin-sozluk-tablo">
                    <thead><tr>${basliklar.map((b) => `<th>${esc(b)}</th>`).join("")}</tr></thead>
                    <tbody>${satirHtml || `<tr><td colspan="8" class="admin-bos-satir">${tum.length ? "Sorunlu kayıt yok." : "Kayıt yok."}</td></tr>`}</tbody></table></div>`,
            csv: csvVerisi(["Kişi", "Ünvan", "Formdaki bölüm", "Formdaki departman", "Durum", "Önerilen bölüm", "Önerilen departman"],
                gosterilen.map(({ k, x }) => [k.ad, alanDegeri(k, "unvan_pozisyon") || "", String(k.cevaplar.bolum ?? ""), String(k.cevaplar.departman ?? ""), x.durum, x.yeniB, x.yeniD]))
        };
    }

    function yapiAyarla(key, alan, deger) {
        const { bilgi, birimler } = etkinYapi();
        const ad = birimler.get(key)?.ad || key;
        const simdiki = bilgi(ad);
        sozluk._yapi = { ...(sozluk._yapi || {}) };
        const yeni = { tur: simdiki.tur, ust: simdiki.ust, [alan]: String(deger ?? "").trim() };
        if (yeni.tur === "departman") yeni.ust = "";
        sozluk._yapi[key] = yeni;
        sozlukYaz();
        ciz();
    }

    // =====================================================================
    // Veri tamamlama: analizleri zayıflatan eksik / okunamayan cevaplar,
    // etkiledikleri analiz ve görüşmeciye sorulacak soru.
    // =====================================================================
    const TAMAMLAMA_ONCELIK = ["Düşük", "Orta", "Yüksek"];

    function eksikBilgiler(k) {
        const c = k.cevaplar;
        const kr = kisiKriterleri(k);
        const y = isYuku(k);
        const liste = [];
        const ekle = (oncelik, konu, etki, soru) => liste.push({ oncelik, konu, etki, soru });
        const bos = (alan) => !varMi(c[alan]) || (Array.isArray(c[alan]) && !c[alan].some((x) => varMi(x)));

        // Kimlik ve organizasyon
        if (bos("unvan_pozisyon")) ekle(2, "Ünvan", "tüm ünvan / kademe analizleri", "Ünvanınız / pozisyonunuz nedir?");
        const { birimler, bilgi } = etkinYapi();
        const birim = birimKontrolu(k, bilgi, birimler);
        if (birim.tur !== "tamam") ekle(2, "Bölüm / departman", "bölüm ve departman bazındaki tüm analizler, yönetim raporu",
            `Bağlı olduğunuz departman (ana birim) ve bölüm (alt birim) nedir? (Kontrol: ${birim.durum})`);
        if (bos("haftalik_gun")) ekle(2, "Haftalık çalışma günü", "iş yükü, kapasite doluluğu, görev yüzdeleri", "Haftada kaç gün çalışıyorsunuz? (5 / 6)");
        if (bos("gorusmeci")) ekle(1, "Görüşmeci", "takip ve görüşmeci karşılaştırması", "Görüşmeyi kim yaptı?");
        if (bos("vardiya")) ekle(0, "Vardiya", "vardiya karşılaştırması", "Hangi vardiyada çalışıyorsunuz?");

        // Görevler ve iş yükü
        const gorevler = (c.gorevler || []).filter((g) => varMi(g.gorev));
        if (!gorevler.length) ekle(2, "Görevler", "iş yükü, görev tanımı, performans, eğitim, otomasyon", "Görev ve sorumluluklarınızı süre, sıklık ve adetleriyle sayar mısınız?");
        else {
            const hesapsiz = (c.gorevler || []).map((g, i) => ({ g, s: y.satirlar[i] })).filter(({ g, s }) => varMi(g.gorev) && s && s.aylik == null);
            if (hesapsiz.length) ekle(1, `Görev süre / sıklığı (${hesapsiz.length} görev)`, "iş yükü ve görev payları",
                `Şu görevlerin süresi (dakika) ve sıklığı nedir: ${hesapsiz.slice(0, 4).map(({ g }) => `"${metinKisalt(String(g.gorev).trim(), 50)}"`).join(", ")}${hesapsiz.length > 4 ? " …" : ""}?`);
            if (y.hesaplanan && y.oran > 1.5) ekle(2, "Görev süreleri (çift sayım şüphesi)", "görev payları",
                `Görevlerin toplamı ayda ${dk(y.toplam / 60)} saat çıkıyor. Süreler işlem başı mı, günlük toplam mı? Aynı anda yapılan işler var mı? (Çift sayılan görevin payı büyük görünür.)`);
        }
        if (bos("rol_amaci")) ekle(1, "Görevin amacı", "görev tanımı", "Görevinizin genel amacını bir iki cümleyle anlatır mısınız?");

        // İşe alım ve eğitim
        if (kr.egitim == null) ekle(1, bos("egitim") ? "Eğitim düzeyi" : "Eğitim düzeyi (okunamadı)", "işe alım kriterleri", "Bu pozisyon için asgari eğitim düzeyi ne olmalı (ilkokul, lise, ön lisans, lisans…)?");
        if (kr.deneyimAy == null && !kr.deneyimSartDegil) ekle(1, bos("yeni_deneyim") ? "Deneyim süresi" : "Deneyim süresi (okunamadı)", "işe alım kriterleri, eğitim ihtiyacı", "Pozisyona yeni başlayacak kişinin kaç yıl / ay deneyimi olmalı?");
        if (kr.isbasiAy == null) ekle(1, bos("yetkinlik_suresi") ? "İş başı eğitim süresi" : "İş başı eğitim süresi (okunamadı)", "uyum ve eğitim ihtiyacı", "Yeni gelen biri işi tam yapabilmek için kaç ay iş başı eğitimine ihtiyaç duyar?");
        if (!kr.sertifikaCevap) ekle(0, "Lisans / sertifika", "işe alım kriterleri, eğitim", "Bu iş için gerekli belge veya sertifika var mı (hijyen, HACCP, forklift…)? Yoksa 'yok' yazın.");
        if (bos("diger_bilgi_beceri")) ekle(0, "Bilgi ve beceriler", "işe alım yetkinlikleri", "Bu işi yapacak kişide hangi beceriler olmalı?");

        // Riskler ve çalışma koşulları
        if (!(c.ortamlar || []).length) ekle(1, "Çalışma ortamı", "çalışma koşulları, İSG eğitimleri", "İşinizi hangi ortamlarda yapıyorsunuz (büro, atölye, depo…) ve hangi koşullara maruz kalıyorsunuz?");
        if (!c.risk_kaza_siddet || !c.risk_kaza_siklik) ekle(1, "İş kazası riski", "risk matrisi, İSG önceliği", "İş kazası riskinin şiddeti ve sıklığı nedir (düşük / orta / yüksek)?");
        if (isaretli(c.risk_meslek_var) && (!c.risk_meslek_siddet || !c.risk_meslek_siklik)) ekle(1, "Meslek hastalığı riski", "risk matrisi", "Meslek hastalığı riskinin şiddeti ve sıklığı nedir?");
        // "Yok" geçerli bir cevaptır; yalnızca hiç yazılmamışsa eksik sayılır
        if (!(c.vekalet_eden || []).some((x) => String(x ?? "").trim() && !anlamsizMi(String(x)))) ekle(1, "Vekâlet eden", "yedeklilik riski", "Siz yokken işinize kim bakıyor? Yoksa 'yok' yazın.");

        // Performans, hata, memnuniyet
        if (bos("olasi_hatalar")) ekle(0, "Olası hatalar", "kalite göstergeleri, eğitim ihtiyacı", "İşinizde yapılabilecek hatalar neler, kim fark eder?");
        if (!beyanGostergeleri(c).length) ekle(0, "Performans göstergesi", "performans standartları", "İşinizin başarısı neyle ölçülebilir (miktar, süre, hata sayısı…)?");
        if (bos("memnuniyet")) ekle(0, "İş memnuniyeti", "memnuniyet, öncelikli bölümler", "İşinizden memnuniyetinizi 1-5 arasında puanlar mısınız?");
        if (k.durum !== "tamamlandi") ekle(0, "Kayıt durumu", "veri durumu", "Görüşme tamamlandıysa kaydı 'Tamamlandı' yapın.");
        return liste.sort((a, b) => b.oncelik - a.oncelik);
    }

    const tamamlamaSorumlu = (k) => alanDegeri(k, "gorusmeci") || "(görüşmeci belirtilmemiş)";

    function tamamlamaOzet(liste) {
        const satirlar = liste.map((k) => ({ k, e: eksikBilgiler(k) }));
        const konu = new Map();
        satirlar.forEach(({ e }) => e.forEach((x) => {
            const ad = x.konu.replace(/ \(\d+ görev\)$/, "").replace(/ \(okunamadı\)$/, "");
            const m = konu.get(ad) || { n: 0, oncelik: 0, etki: x.etki };
            m.n++;
            m.oncelik = Math.max(m.oncelik, x.oncelik);
            konu.set(ad, m);
        }));
        const yuksekli = satirlar.filter(({ e }) => e.some((x) => x.oncelik === 2)).length;
        const toplam = satirlar.reduce((t, { e }) => t + e.length, 0);
        const max = Math.max(1, ...[...konu.values()].map((m) => m.n));
        const basliklar = ["Eksik bilgi", "Öncelik", "Kişi", "Etkilediği analizler"];
        const tablo = [...konu.entries()].sort((a, b) => b[1].oncelik - a[1].oncelik || b[1].n - a[1].n).map(([ad, m]) => [ad, oncelikHucre(m.oncelik),
            { t: String(m.n), h: `<span class="admin-doluluk-sar"><span class="admin-doluluk"><span class="admin-doluluk-bar" style="width:${(m.n / max) * 100}%"></span></span><span class="admin-sayi">${m.n}</span></span>`, s: "admin-doluluk-hucre" },
            m.etki]);
        return {
            html: `<div class="admin-vurgu-kutu">${liste.length} kişiden <strong>${satirlar.filter(({ e }) => e.length).length}</strong> kişide toplam <strong>${toplam}</strong> eksik bilgi var;
                    <strong>${yuksekli}</strong> kişide analizi doğrudan bozan yüksek öncelikli eksik (ünvan, bölüm / departman, haftalık gün, görevler).</div>
                <p class="admin-not">Eksikleri ✎ ile kişinin formunda ya da Kişiler &gt; Tabloda düzenle ile tamamlayabilirsiniz; tamamlanan bilgi bütün analizlere ve yönetim raporuna hemen yansır.
                    "Görüşmeci bazında" görünümü, görüşmecilere verilecek takip listesini üretir.</p>
                ${tabloHtml(basliklar, tablo, "Eksik bilgi yok.")}`,
            csv: csvVerisi(basliklar, tablo)
        };
    }

    function tamamlamaKisi(liste) {
        const satirlar = siraliKisiler(liste).map((k) => ({ k, e: eksikBilgiler(k) })).filter(({ e }) => e.length)
            .sort((a, b) => b.e.filter((x) => x.oncelik === 2).length - a.e.filter((x) => x.oncelik === 2).length || b.e.length - a.e.length);
        const basliklar = ["Kişi", "Görüşmeci", "Bölüm", "Yüksek", "Orta", "Düşük", "Eksikler"];
        const tablo = satirlar.map(({ k, e }) => [
            { t: k.ad, h: `${kisiHucre(k).h} <button type="button" class="admin-kisi-link admin-duzenle-kisayol" data-duzenle-ac="${esc(k.id)}" title="Formu düzenle">✎</button>` },
            tamamlamaSorumlu(k), alanDegeri(k, "bolum") || "-",
            ...[2, 1, 0].map((o) => sayiHucresi(e.filter((x) => x.oncelik === o).length)),
            { t: e.map((x) => x.konu).join("; "), h: e.map((x) => `<span title="${esc(x.soru)}">${x.oncelik === 2 ? "<strong>" : ""}${esc(x.konu)}${x.oncelik === 2 ? "</strong>" : ""}</span>`).join(" · ") }]);
        return {
            html: `<p class="admin-not">${satirlar.length} kişide eksik var. Kalın olanlar yüksek önceliklidir; sorulacak soruyu görmek için eksiğin üzerine gelin, formu açmak için ✎.</p>
                ${tabloHtml(basliklar, tablo, "Eksik bilgi yok.")}`,
            csv: csvVerisi(basliklar, tablo)
        };
    }

    function takipListesiHtml(liste, kimlik = true) {
        const gruplar = new Map();
        siraliKisiler(liste).forEach((k) => {
            const e = eksikBilgiler(k).filter((x) => x.oncelik >= durum.tamamlamaEsik);
            if (!e.length) return;
            const g = tamamlamaSorumlu(k);
            if (!gruplar.has(g)) gruplar.set(g, []);
            gruplar.get(g).push({ k, e });
        });
        const bolumler = [...gruplar.entries()].sort((a, b) => karsilastir(a[0], b[0])).map(([g, kisiler]) => `<h2>${esc(g)} <span class="admin-not">(${kisiler.length} kişi)</span></h2>
            ${kisiler.map(({ k, e }) => `<h3>${esc(k.ad)} <span class="admin-not">${esc([alanDegeri(k, "unvan_pozisyon"), alanDegeri(k, "bolum")].filter(Boolean).join(" · "))}</span></h3>
                <ol>${e.map((x) => `<li>${x.oncelik === 2 ? "<strong>" : ""}${esc(x.soru)}${x.oncelik === 2 ? "</strong>" : ""} <span class="admin-not">(${esc(x.konu)})</span></li>`).join("")}</ol>`).join("")}`);
        return `<article class="admin-tanim"${kimlik ? ' id="takipBelge"' : ""}>
            <h1>Veri Tamamlama Takip Listesi</h1>
            <p class="admin-not">${esc(tarihFormatlaTR(bugun()))} · ${TAMAMLAMA_ONCELIK[durum.tamamlamaEsik]} ve üstü öncelikli eksikler · kalın sorular analizi doğrudan etkiler.
                Kişisel bilgi içerir; yalnızca ilgili görüşmeciyle paylaşın.</p>
            ${bolumler.join("") || "<p>Eksik bilgi yok.</p>"}
        </article>`;
    }

    function tamamlamaGorusmeci(liste) {
        return {
            html: `<div class="admin-tanim-arac">
                    <div class="admin-cipler">${[[2, "Yalnızca yüksek"], [1, "Orta ve üstü"], [0, "Tümü"]].map(([e, ad]) =>
                        `<button type="button" class="admin-cip-btn${durum.tamamlamaEsik === e ? " secili" : ""}" data-tamamlama-esik="${e}">${ad}</button>`).join("")}</div>
                    <button type="button" class="button secondary small" data-takip-word>Takip listesi (Word)</button>
                </div>
                ${takipListesiHtml(liste)}`,
            csv: null
        };
    }

    function takipWordIndir() {
        const belge = document.getElementById("takipBelge");
        if (belge) wordBelgesiIndir(belge.innerHTML, `veri-tamamlama-takip-${bugun()}.doc`, "Veri Tamamlama Takip Listesi");
    }

    // ---- iş yükü sekmesi ----
    const saatHucre = (dakika) => ({
        t: dakika == null ? "" : (dakika / 60).toFixed(1),
        h: dakika == null ? "-" : dk(dakika / 60),
        s: "admin-sayi"
    });

    const YUK_ACIKLAMA = `Görev süreleri çalışan beyanıdır; aynı anda yürüyen işler ayrı yazıldığından toplamlar kapasite doluluğu olarak yorumlanmaz.
        Esas alınan, her görevin kişinin zamanındaki payıdır: görev süresi / kişinin tüm görevlerinin süresi (kişi başı toplam %100).
        Panel, Word hesabının okuyamadığı süreleri ("2 saat", "30-45") okur, adet sütununa yazılmış sıklığı kullanır ve tek başına günlük mesaiyi
        aşan görevde süreyi toplam sayar; kayıtlar ve Word çıktısı değişmez.`;

    function yukKisiAnalizi(liste) {
        const satirlar = siraliKisiler(liste).map((k) => ({ k, y: isYuku(k) }));
        const payli = satirlar.filter((s) => s.y.hesaplanan);
        const basliklar = ["Kişi", "Ünvan", "Bölüm", "Görev (hesaplanan / toplam)", "En çok zaman alan görevler (pay)", "En büyük pay", "Sürekli görev", "Panelde düzeltilen görev", "Hesaplanamayan görev"];
        const tablo = satirlar.map(({ k, y }) => {
            const gorevler = (k.cevaplar.gorevler || []).map((g, i) => ({ g, yz: y.satirlar[i]?.aylik == null ? null : y.satirlar[i]?.yuzde }))
                .filter((x) => x.yz != null).sort((a, b) => b.yz - a.yz);
            const enBuyuk = gorevler[0]?.yz;
            return [kisiHucre(k), alanDegeri(k, "unvan_pozisyon") || "-", alanDegeri(k, "bolum") || "-",
                { t: `${y.hesaplanan}/${y.satirlar.length}`, h: `${y.hesaplanan}/${y.satirlar.length}`, s: "admin-sayi" },
                gorevler.length ? gorevler.slice(0, 3).map((x) => `${metinKisalt(String(x.g.gorev ?? "").trim() || "(görev adı yok)", 60)} %${Math.round(x.yz)}`).join(" · ") : "-",
                { t: enBuyuk == null ? "" : String(Math.round(enBuyuk)), h: enBuyuk == null ? "-" : `%${Math.round(enBuyuk)}`, s: "admin-sayi" },
                { t: String((k.cevaplar.gorevler || []).filter((g) => g.sa === "S").length), h: String((k.cevaplar.gorevler || []).filter((g) => g.sa === "S").length), s: "admin-sayi" },
                { t: String(y.duzeltilen), h: y.duzeltilen ? String(y.duzeltilen) : "-", s: "admin-sayi" },
                { t: String(y.hesapsiz), h: y.hesapsiz ? String(y.hesapsiz) : "-", s: "admin-sayi" }];
        });
        const hesapsizKisi = satirlar.filter((s) => s.y.hesapsiz).length;
        return {
            html: `<div class="admin-vurgu-kutu"><strong>${payli.length}</strong> / ${satirlar.length} kişide görev payları hesaplandı${hesapsizKisi ? ` · <strong>${hesapsizKisi}</strong> kişide süresi okunamayan görev var (paylara girmez)` : ""}.</div>
                <p class="admin-not">${YUK_ACIKLAMA} Süresi okunamayan görevi düzeltmek için kişinin adına tıklayıp <strong>Düzenle</strong>'yi kullanın.</p>
                ${tabloHtml(basliklar, tablo)}`,
            csv: csvVerisi(basliklar, tablo)
        };
    }

    function yukGorevAnalizi(liste) {
        const satirlar = [];
        liste.forEach((k) => {
            const y = isYuku(k);
            (k.cevaplar.gorevler || []).forEach((g, i) => {
                const s = y.satirlar[i];
                if (!s || (!s.duzeltildi && s.aylik != null)) return;
                if (!String(g.gorev ?? "").trim() && bosMu(g.yuzde)) return;
                satirlar.push({ k, g, s });
            });
        });
        satirlar.sort((a, b) => Number(b.s.aylik == null) - Number(a.s.aylik == null) || (b.s.ham ?? 0) - (a.s.ham ?? 0));
        const basliklar = ["Kişi", "Görev", "Süre (dk)", "Sıklık", "Adet", "Ham aylık (saat)", "Düzeltilmiş aylık (saat)", "Açıklama"];
        const tablo = satirlar.map(({ k, g, s }) => [kisiHucre(k), metinKisalt(String(g.gorev ?? "").trim() || "(görev adı yok)", 90),
            String(g.yuzde ?? "").trim() || "-",
            [g.gunluk, g.belirli, g.duzensiz].map((v) => String(v ?? "").trim()).filter(Boolean).join(" / ") || "-",
            String(g.adet ?? "").trim() || "-", saatHucre(s.ham), saatHucre(s.aylik),
            s.aylik == null ? etiketHucre(`Hesaba girmedi: ${s.neden}`, "kirmizi") : s.notlar.join("; ")]);
        const duzeltilen = satirlar.filter((x) => x.s.aylik != null).length;
        return {
            html: `<p class="admin-not">${duzeltilen} görev panelde düzeltilerek hesaplandı, ${satirlar.length - duzeltilen} görev hesaba girmedi.
                Asıl düzeltme kayıtta yapılmalı: kişiye tıklayıp <strong>Düzenle</strong> ile süreyi, sıklığı ya da adedi düzeltin.</p>
                ${tabloHtml(basliklar, tablo, "Düzeltilen ya da hesaplanamayan görev yok.")}`,
            csv: csvVerisi(basliklar, tablo)
        };
    }

    function yukBirimAnalizi(liste) {
        const turler = [...KATEGORILER].map((x) => x.ad);
        const tablo = (alan) => {
            const gruplar = new Map();
            liste.forEach((k) => {
                const ad = grupDegeri(k, alan) || "(boş)";
                if (!gruplar.has(ad)) gruplar.set(ad, []);
                gruplar.get(ad).push(k);
            });
            return [...gruplar.entries()].sort((a, b) => b[1].length - a[1].length || karsilastir(a[0], b[0])).map(([ad, kisiler]) => {
                const verili = kisiler.filter((k) => isYuku(k).hesaplanan);
                const p = zamanProfili(verili);
                const sinifli = p.reduce((t, x) => t + x.oran, 0);
                const hucre = (oran) => ({ t: verili.length ? String(Math.round(oran * 100)) : "", h: verili.length && oran >= 0.005 ? `%${Math.round(oran * 100)}` : "-", s: "admin-sayi" });
                return [ad, { t: String(kisiler.length), h: String(kisiler.length), s: "admin-sayi" }, { t: String(verili.length), h: String(verili.length), s: "admin-sayi" },
                    ...turler.map((t) => hucre(p.find((x) => x.ad === t)?.oran || 0)), hucre(verili.length ? Math.max(0, 1 - sinifli) : 0)];
            });
        };
        const basliklar = ["Birim", "Kişi", "Görev verisi olan", ...turler, "Diğer"];
        const bolum = tablo("bolum");
        return {
            html: `<p class="admin-not">Birimdeki kişilerin zamanının iş türlerine dağılımı: her görevin kişinin zamanındaki payı esas alınır (kişi başı toplam %100), kişiler eşit ağırlıktadır;
                satır toplamı %100'dür. İş türü görev metnindeki anahtar kelimelere göre belirlenir; bir türe bağlanamayan görevler "Diğer"dedir.</p>
                ${altBaslik("Bölüm")}${tabloHtml(basliklar, bolum)}
                ${altBaslik("Departman")}${tabloHtml(basliklar, tablo("departman"))}
                ${altBaslik("Ünvan")}${tabloHtml(basliklar, tablo("unvan_pozisyon"))}`,
            csv: csvVerisi(basliklar, bolum)
        };
    }

    // ---- analiz sekmeleri ----
    // =====================================================================
    // Değerleme hazırlığı: görüşme cevaplarından 15 faktör için kanıt özeti (İş Değerleme El Kitabı;
    // İş Analizi Uygulayıcı El Kitabı 1.1 ve 6). Seviye (L1–L5) önermez; seviye komitenindir.
    // Görüşme beyanı "D" sınıfı kanıttır; L4–L5 için A/B (belge, kayıt) + C (gözlem) gerekir.
    // =====================================================================
    const metinVar = (v) => { const s = String(v ?? "").trim(); return !!s && !YOK_DEGER.test(s) && !anlamsizMi(s); };
    const tabloVar = (c, alan, sutun) => (Array.isArray(c[alan]) ? c[alan] : []).filter((r) => metinVar(r?.[sutun]));
    const DEGERLEME_FAKTORLERI = [
        { id: "F01", ad: "Eğitim ve Teknik Bilgi", agirlik: "7,0", kaynak: "4.1, 4.3",
            soru: "Rolü güvenli ve doğru icra etmek için gerekli formel eğitim ve teknik bilgi derinliği nedir?",
            kanit: "Görev tanımındaki zorunlu nitelik, SOP / iş talimatı, eğitim planı, mesleki yeterlilik gereği" },
        { id: "F02", ad: "Dijital / Sistem / Ekipman Yetkinliği", agirlik: "2,5", kaynak: "2.6, 4.4",
            soru: "Rol hangi seviyede sistem, otomasyon, ölçüm cihazı veya ERP kullanımı gerektiriyor?",
            kanit: "Sistem erişim yetkileri, kullanılan cihaz / yazılım listesi, rapor örnekleri" },
        { id: "F03", ad: "Sertifikasyon ve Yetkilendirme", agirlik: "4,5", kaynak: "4.2",
            soru: "Rolün yürütülmesi için hangi zorunlu sertifika, lisans veya yasal yetkilendirme gerekir?",
            kanit: "Zorunlu sertifika listesi, mevzuat gereği, yetki yazıları, atama belgeleri" },
        { id: "F04", ad: "Deneyim / Ustalık", agirlik: "4,5", kaynak: "6.1, 6.2",
            soru: "Rolün güvenli ve kaliteli icrası için ne seviyede işe özgü deneyim gerekir?",
            kanit: "Rol gereklilikleri, yetkinlik matrisi, eğitim / yetiştirme planı, ilan şartları" },
        { id: "F05", ad: "Problem Çözme ve Analiz", agirlik: "9,0", kaynak: "7.1, 7.2, 11",
            soru: "Rol standart dışı durumları ne ölçüde analiz eder ve kök neden çözümü üretir?",
            kanit: "KPI ve kök neden kayıtları, CAPA / uygunsuzluk dosyaları, son 12 ayda çözülen 2–3 gerçek problem örneği" },
        { id: "F06", ad: "Karar Verme ve Otonomi", agirlik: "10,0", kaynak: "2.2, 3.6, 3.7",
            soru: "Rolün verdiği kararların bağımsızlığı ve geri döndürülemezliği ne düzeydedir?",
            kanit: "Onay matrisi, delegasyon / yetki tablosu, bütçe limitleri, karar örnekleri" },
        { id: "F07", ad: "Sonuç / Üretim / Servis Sorumluluğu", agirlik: "8,0", kaynak: "2.5, 2.8, 3.1.2",
            soru: "Rol üretim, kalite, servis veya çıktı KPI'larından hangilerinden sorumludur?",
            kanit: "KPI sahipliği (PER-Y01 karne / kişisel KPI kartı), üretim ve kalite raporları, servis seviyeleri" },
        { id: "F08", ad: "Finansal + Yasal / Mevzuat + Çevresel Uyum", agirlik: "12,0", kaynak: "3.7, 4.7, 7.3",
            soru: "Rolün mevzuat, denetim, çevre, bütçe veya izin süreçlerinde hesap verebilirliği nedir?",
            kanit: "Denetim kayıtları, bütçe sahipliği, izin süreçleri, SUBİS, nakil / menşe, teknik şartname, görev tanımındaki mevzuat temas noktası" },
        { id: "F09", ad: "İnsan Yönetimi / Gözetim", agirlik: "7,0", kaynak: "9.1–9.4, 3.7",
            soru: "Rolün ekip yönetimi, vardiya planlama ve performans yönetimi sorumluluğu nedir?",
            kanit: "Organizasyon şeması, ekip sayısı (doğrudan / dolaylı), vardiya planı, performans / disiplin yetkisi" },
        { id: "F10", ad: "Koordinasyon ve İletişim", agirlik: "6,0", kaynak: "8.1, 8.4",
            soru: "Rolün fonksiyonlar arası koordinasyon ve iletişim ihtiyacı ne düzeydedir?",
            kanit: "Toplantı akışları, raporlama hatları, süreç arayüzleri, iç / dış kontaklar" },
        { id: "F11", ad: "Temsil ve Müşteri / Tedarikçi Yönetimi", agirlik: "3,5", kaynak: "8.2, 3.7",
            soru: "Rol dış paydaşlarla ne düzeyde bağlayıcı temas ve temsil kurar?",
            kanit: "Denetim tutanakları, müşteri / tedarikçi temas kayıtları, resmî temsil görevi, sözleşme yetkisi" },
        { id: "F12", ad: "Dikkat, Hata Etkisi ve Güvenlik Kritiklik", agirlik: "7,0", kaynak: "4.7.1, 4.6 riskler",
            soru: "Hata yapıldığında iş kazası, ürün güvenliği, çevre veya itibar etkisi ne olur?",
            kanit: "Risk değerlendirmesi, olay / kaza kayıtları, kritik kontrol noktaları (HACCP / CCP), biyogüvenlik prosedürü" },
        { id: "F13", ad: "Zihinsel Çaba ve Tempo", agirlik: "6,0", kaynak: "3.5, 11",
            soru: "Rol sürekli dikkat, çoklu takip ve yoğun dönem yükü açısından hangi seviyededir?",
            kanit: "İş yükü verisi, dönemsel dalgalanma, vardiya akışı, eş zamanlı takip edilen iş sayısı" },
        { id: "F14", ad: "Fiziksel Çaba ve El Becerisi", agirlik: "4,5", kaynak: "3.5",
            soru: "Rolün fiziksel efor, koordinasyon ve el becerisi ihtiyacı ne düzeydedir?",
            kanit: "Saha gözlemi, yük / ekipman bilgisi, risk profili, ergonomi değerlendirmesi" },
        { id: "F15", ad: "Çalışma Koşulları, Vardiya ve Çevresel Maruziyet", agirlik: "8,5", kaynak: "1 (mesai, nöbet), 4.5, 4.6",
            soru: "Rolün çalışma ortamı, vardiya yapısı, uzak lokasyon ve çevresel maruziyeti ne düzeydedir?",
            kanit: "Vardiya planı, lokasyon, KKD gereksinimi, risk profili, konaklama / ulaşım yapısı, Çalışma Koşulları ve Risk Profili Formu (F-05)" }
    ];

    // Bir ünvanın (kişi grubunun) her faktör için sinyali: { kisi: cevabı olan kişi sayısı, metin }
    function faktorSinyalleri(ks) {
        const n = ks.length;
        const say = (fn) => ks.filter(fn).length;
        const kac = (x) => `${x}/${n}`;
        const ilk = (dizi, adet = 3) => dizi.slice(0, adet).join(", ");
        const ortSayi = (alan) => ort(ks.map((k) => sayiyaCevir(k.cevaplar[alan])));
        const yetkiSay = (deger) => say((k) => (k.cevaplar.yetkiler || []).includes(deger));
        const yetkiAd = (deger) => SORULAR.find((s) => s.id === "yetkiler")?.secenekler.find((s) => s.deger === deger)?.etiket || deger;
        const profil = iseAlimProfili(ks);
        const oneri = (kr) => profil.satirlar.find((s) => s.kriter === kr)?.oneri || "-";
        const kos = ks.map(kisiKosullari);
        const hatalar = ks.flatMap(hataIhtiyaclari);
        const sistem = enSik(ks.flatMap((k) => (k.cevaplar.sistemler || []).flatMap(listeMaddeleri).map(sistemAdi)));
        const arac = enSik(ks.flatMap((k) => (k.cevaplar.araclar || []).flatMap(listeMaddeleri)));
        const belge = enSik(ks.flatMap((k) => (k.cevaplar.lisans_sertifikalar || []).flatMap(listeMaddeleri))).filter((s) => !YOK_DEGER.test(s));
        const belgeCevap = say((k) => (k.cevaplar.lisans_sertifikalar || []).some((x) => String(x ?? "").trim()));
        const faktor = new Map();
        kos.forEach((x) => x.faktorler.forEach((f) => faktor.set(f, (faktor.get(f) || 0) + 1)));
        const yuksekRisk = kos.filter((x) => (x.kaza ?? 0) >= 6 || (x.meslek ?? 0) >= 6).length;
        const s = {
            F01: { kisi: say((k) => metinVar(k.cevaplar.egitim) || metinVar(k.cevaplar.diger_bilgi_beceri)),
                metin: `Asgari eğitim önerisi: ${oneri("Asgari eğitim düzeyi")} · eğitim cevabı ${kac(say((k) => metinVar(k.cevaplar.egitim)))} · beceri cevabı ${kac(say((k) => metinVar(k.cevaplar.diger_bilgi_beceri)))}` },
            F02: { kisi: say((k) => (k.cevaplar.sistemler || []).some(metinVar) || (k.cevaplar.araclar || []).some(metinVar)),
                metin: `${sistem.length} sistem${sistem.length ? ` (${ilk(sistem)})` : ""} · ${arac.length} makine / ekipman${arac.length ? ` (${ilk(arac)})` : ""} · kullanım düzeyi sorulmadı` },
            F03: { kisi: belgeCevap,
                metin: belge.length ? `${belge.length} belge: ${ilk(belge, 4)} · zorunluluk dayanağı sorulmadı` : belgeCevap ? "Zorunlu belge belirtilmedi ('yok')" : "-" },
            F04: { kisi: say((k) => metinVar(k.cevaplar.yeni_deneyim) || metinVar(k.cevaplar.yetkinlik_suresi)),
                metin: `Deneyim önerisi: ${oneri("Asgari deneyim süresi")} · iş başı eğitim: ${oneri("İş başı eğitim süresi")}` },
            F05: { kisi: say((k) => metinVar(k.cevaplar.kompleks_ornekler) || metinVar(k.cevaplar.gelistirilen_metotlar) || tabloVar(k.cevaplar, "zor_yanlar", "konu").length),
                metin: `Problem örneği yazan ${kac(say((k) => metinVar(k.cevaplar.kompleks_ornekler)))} · yöntem geliştiren ${kac(say((k) => metinVar(k.cevaplar.gelistirilen_metotlar)))} · zor yan yazan ${kac(say((k) => tabloVar(k.cevaplar, "zor_yanlar", "konu").length > 0))}` },
            F06: { kisi: say((k) => (k.cevaplar.yetkiler || []).length || metinVar(k.cevaplar.mevcut_yetkiler)),
                metin: `Kişi başı ${virgul(ort(ks.map((k) => (k.cevaplar.yetkiler || []).length)))} yetki · en sık: ${ilk(enSik(ks.flatMap((k) => (k.cevaplar.yetkiler || []).map(yetkiAd)))) || "-"} · işi onaylanan ${kac(say((k) => (k.cevaplar.kontrol_tablosu || []).some((r) => ["kontrol", "paraf", "imza", "makam"].some((x) => (Array.isArray(r[x]) ? r[x].length : metinVar(r[x]))))))} · onay sınırı sorulmadı` },
            F07: { kisi: say((k) => metinVar(k.cevaplar.performans_gostergeleri) || metinVar(k.cevaplar.ciktilar) || tabloVar(k.cevaplar, "giden_belgeler", "belge").length),
                metin: `Sonucu ölçülen ${kac(say((k) => ["Evet", "Kısmen"].includes(String(k.cevaplar.performans_olcum ?? "").trim())))} · gösterge yazan ${kac(say((k) => beyanGostergeleri(k.cevaplar).length > 0))} · çıktı yazan ${kac(say((k) => metinVar(k.cevaplar.ciktilar) || tabloVar(k.cevaplar, "giden_belgeler", "belge").length > 0))} · KPI sahipliği (sahip / katkı) sorulmadı` },
            F08: { kisi: say((k) => metinVar(k.cevaplar.politika_prosedur) || tabloVar(k.cevaplar, "gizli_bilgiler", "konu").length || ["y_harcama", "y_satinalma", "y_imza"].some((y) => (k.cevaplar.yetkiler || []).includes(y))),
                metin: `Mevzuat / prosedür yazan ${kac(say((k) => metinVar(k.cevaplar.politika_prosedur)))} · gizli bilgi ${kac(say((k) => tabloVar(k.cevaplar, "gizli_bilgiler", "konu").length > 0))} · harcama ${yetkiSay("y_harcama")}, satın alma ${yetkiSay("y_satinalma")}, imza ${yetkiSay("y_imza")} kişi` },
            F09: { kisi: say((k) => String(k.cevaplar.liderlik_var ?? "").trim() !== "" || metinVar(k.cevaplar.dogrudan_sayi)),
                metin: `Bağlı personeli olan ${kac(say((k) => String(k.cevaplar.liderlik_var ?? "").trim() === "Evet" || (sayiyaCevir(k.cevaplar.dogrudan_sayi) || 0) > 0))} · ortalama doğrudan ${virgul(ortSayi("dogrudan_sayi"))}, dolaylı ${virgul(ortSayi("dolayli_sayi"))} · disiplin ${yetkiSay("y_disiplin")}, ceza ${yetkiSay("y_ceza")}, ödül ${yetkiSay("y_odul")} kişi · resmî / fiili ayrımı sorulmadı` },
            F10: { kisi: say((k) => tabloVar(k.cevaplar, "ic_kontaklar", "kisi").length || metinVar(k.cevaplar.etkilenenler)),
                metin: `Kişi başı ${virgul(ort(ks.map((k) => tabloVar(k.cevaplar, "ic_kontaklar", "kisi").length)))} iç temas · yanlış işten etkilenen yazan ${kac(say((k) => metinVar(k.cevaplar.etkilenenler)))} · temasın niteliği sorulmadı` },
            F11: { kisi: say((k) => tabloVar(k.cevaplar, "dis_kontaklar", "kisi").length || (k.cevaplar.yetkiler || []).includes("y_temsil")),
                metin: `Dış teması olan ${kac(say((k) => tabloVar(k.cevaplar, "dis_kontaklar", "kisi").length > 0))} · temsil yetkisi ${yetkiSay("y_temsil")} kişi · bağlayıcı karar yetkisi sorulmadı` },
            F12: { kisi: say((k) => tabloVar(k.cevaplar, "olasi_hatalar", "hata").length || RISK_SEVIYE.includes(k.cevaplar.risk_kaza_siddet)),
                metin: `${hatalar.length} olası hata · kurum dışına yansıyan ${hatalar.filter((h) => h.neden.includes("kurum dışına")).length}, giderilemeyen ${hatalar.filter((h) => h.neden.includes("giderilemiyor")).length} · yüksek İSG riski beyanı ${kac(yuksekRisk)} · son 24 ay olay kaydı sorulmadı` },
            F13: { kisi: say((k) => metinVar(k.cevaplar.caba_zihinsel_yuzde) || tabloVar(k.cevaplar, "zor_yanlar", "konu").length),
                metin: `Zihinsel çaba ortalama %${ortSayi("caba_zihinsel_yuzde") == null ? "-" : Math.round(ortSayi("caba_zihinsel_yuzde"))} · zor yan yazan ${kac(say((k) => tabloVar(k.cevaplar, "zor_yanlar", "konu").length > 0))} · eş zamanlı takip sayısı sorulmadı` },
            F14: { kisi: say((k) => metinVar(k.cevaplar.caba_fiziksel_yuzde) || metinVar(k.cevaplar.caba_fiziksel_aciklama)),
                metin: `Fiziksel çaba ortalama %${ortSayi("caba_fiziksel_yuzde") == null ? "-" : Math.round(ortSayi("caba_fiziksel_yuzde"))} · açıklama yazan ${kac(say((k) => metinVar(k.cevaplar.caba_fiziksel_aciklama)))} · yük sınıfı sorulmadı` },
            F15: { kisi: say((k) => (k.cevaplar.ortam_faktor || []).length || metinVar(k.cevaplar.fazla_mesai) || metinVar(k.cevaplar.nobet)),
                metin: `Ortam: ${ilk([...faktor.entries()].sort((a, b) => b[1] - a[1]).map(([f, x]) => `${f.toLocaleLowerCase("tr-TR")} ${x}`)) || "-"} · fazla mesai ortalama ${virgul(ort(kos.map((x) => x.mesai)))} saat/ay · nöbet ${kac(kos.filter((x) => (x.nobet ?? 0) > 0).length)} · masa başı %${ortSayi("yuzde_masa") == null ? "-" : Math.round(ortSayi("yuzde_masa"))}` }
        };
        return DEGERLEME_FAKTORLERI.map((f) => ({ ...f, ...s[f.id], kanitSinifi: s[f.id].kisi ? "D (beyan)" : "Eksik" }));
    }

    const degerlemeUnvanlari = (liste) => tanimSecenekleri(liste).filter((s) => s.id.startsWith("u:")).sort((a, b) => b.kisiler.length - a.kisiler.length || karsilastir(a.baslik, b.baslik));

    function degerlemeOzet(liste) {
        const unvanlar = degerlemeUnvanlari(liste);
        const basliklar = ["Ünvan", "Görüşme", "Beyanla desteklenen faktör", "Kanıtı olmayan faktörler", "A/B/C kanıtı"];
        const satirlar = unvanlar.map((u) => {
            const f = faktorSinyalleri(u.kisiler);
            const eksik = f.filter((x) => !x.kisi).map((x) => x.id);
            return [u.baslik, sayiHucresi(u.kisiler.length), { t: String(15 - eksik.length), h: `${15 - eksik.length}/15`, s: "admin-sayi" }, eksik.join(", ") || "-", "Bekleniyor"];
        });
        return {
            html: `<div class="admin-vurgu-kutu">${unvanlar.length} ünvan için 15 faktörün kanıt durumu. Görüşme cevapları yalnız <strong>D (beyan)</strong> sınıfı kanıttır;
                    L4–L5 seviyesi için A (resmî belge) / B (sistem kaydı) ve C (gözlem) kanıtı gerekir. Panel seviye önermez, seviyeyi değerleme komitesi belirler.</div>
                <p class="admin-not">Faktörler ve aranacak kanıtlar İş Değerleme El Kitabı'ndan; eski formun faktör eşlemesi İş Analizi Uygulayıcı El Kitabı 1.1'den alınmıştır.
                    Ayrıntı için "Faktör sinyalleri" sekmesinde ünvan seçin.</p>
                ${tabloHtml(basliklar, satirlar, "Ünvan yok.")}`,
            csv: csvVerisi(basliklar, satirlar)
        };
    }

    function degerlemeBelgeHtml(secim) {
        const f = faktorSinyalleri(secim.kisiler);
        return `<article class="admin-tanim" id="degerBelge">
            <h2>Değerleme Hazırlık Dosyası: ${esc(secim.baslik)}</h2>
            <p class="admin-not">Komite kopyası · kişi adı içermez · ${secim.kisiler.length} görüşmeden · ${tarihFormatlaTR(bugun())} · seviye önerisi değildir; seviyeyi değerleme komitesi kanıtla belirler</p>
            <table class="admin-tanim-tablo"><thead><tr><th>Faktör</th><th>Ağırlık</th><th>Eski form</th><th>Görüşmeden sinyal</th><th>Kanıt</th><th>Komite için aranacak kanıt</th></tr></thead><tbody>
                ${f.map((x) => `<tr><td><strong>${esc(x.id)}</strong> ${esc(x.ad)}</td><td class="admin-sayi">%${esc(x.agirlik)}</td><td>${esc(x.kaynak)}</td>
                    <td>${esc(rolMetni(x.metin))}</td><td>${esc(x.kanitSinifi)}${x.kisi ? ` <span class="admin-not">(${x.kisi}/${secim.kisiler.length})</span>` : ""}</td><td class="admin-not">${esc(x.kanit)}</td></tr>`).join("")}
            </tbody></table>
            <p class="admin-not">Kanıt sınıfı: A resmî belge · B sistem kaydı · C gözlem / bağımsız tanık · D beyan. "Sorulmadı" yazan bilgiler eski formda yoktur; F-02 v2.0'da karşılığı vardır ve görüşmede ya da belgeyle tamamlanmalıdır.</p>
        </article>`;
    }

    function degerlemeUnvan(liste) {
        const unvanlar = degerlemeUnvanlari(liste);
        if (!unvanlar.length) return { html: `<p class="admin-not">Ünvan yok.</p>`, csv: null };
        const secim = unvanlar.find((s) => s.id === durum.degerSecim) || unvanlar[0];
        durum.degerSecim = secim.id;
        const f = faktorSinyalleri(secim.kisiler);
        const basliklar = ["Faktör", "Ad", "Ağırlık %", "Eski form", "Sinyal", "Kanıt", "Aranacak kanıt"];
        return {
            html: `<div class="admin-tanim-arac">
                    <select class="input" data-deger-sec aria-label="Değerleme hazırlığı için ünvan seçin">${unvanlar.map((s) => `<option value="${esc(s.id)}" ${s.id === secim.id ? "selected" : ""}>${esc(s.baslik)} (${s.kisiler.length})</option>`).join("")}</select>
                    <button type="button" class="button secondary small" data-deger-word>Word indir</button>
                    <button type="button" class="button ghost small" data-deger-toplu title="Tüm ünvanların hazırlık dosyası tek Word dosyasında, her biri ayrı sayfada">Tüm ünvanlar (Word)</button>
                </div>
                ${degerlemeBelgeHtml(secim)}`,
            csv: csvVerisi(basliklar, f.map((x) => [x.id, x.ad, x.agirlik, x.kaynak, rolMetni(x.metin), x.kanitSinifi, x.kanit]))
        };
    }

    function degerlemeWordIndir(toplu) {
        if (!toplu) {
            const belge = document.getElementById("degerBelge");
            if (belge) wordBelgesiIndir(belge.innerHTML, `degerleme-hazirlik-${siklikNormal(String(durum.degerSecim || "unvan").replace(/^u:/, "")).replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "")}.doc`, "Değerleme Hazırlık Dosyası");
            return;
        }
        const unvanlar = degerlemeUnvanlari(filtreliKayitlar());
        if (!unvanlar.length) return;
        const sayfaSonu = `<br clear="all" style="page-break-before:always">`;
        const kapak = `<h1>Değerleme Hazırlık Dosyaları</h1><p class="admin-not">${tarihFormatlaTR(bugun())} · ${unvanlar.length} ünvan · komite kopyası, kişi adı içermez · seviye önerisi değildir</p>
            <ol>${unvanlar.map((u) => `<li>${esc(u.baslik)} (${u.kisiler.length} görüşme)</li>`).join("")}</ol>`;
        wordBelgesiIndir([kapak, ...unvanlar.map((u) => degerlemeBelgeHtml(u).replace(' id="degerBelge"', ""))].join(sayfaSonu), `degerleme-hazirlik-${unvanlar.length}-unvan-${bugun()}.doc`, "Değerleme Hazırlık Dosyaları");
        mesajGoster(`${unvanlar.length} ünvanın değerleme hazırlık dosyası tek Word dosyasına indirildi (filtreler uygulandı).`);
    }

    // ---- "Aynı iş" testi (F-02 13.3; Uygulayıcı El Kitabı 2.2): amaç, çıktı/KPI, yetki/onay, koşullar,
    // zorunlu nitelikler. 5/5 aynı iş · 3–4 varyant · ≤2 ayrı iş. Eski formun cevaplarıyla otomatik ön testtir;
    // "?" = bir tarafta veri yok. Sonucu analist ve birinci yönetici teyit eder.
    const kumeBenzerligi = (a, b) => { const x = new Set(a), y = new Set(b); if (!x.size && !y.size) return null; let o = 0; x.forEach((v) => { if (y.has(v)) o++; }); return o / (x.size + y.size - o); };
    let aynisOnbellek = new WeakMap();
    function aynisProfili(k) {
        if (aynisOnbellek.has(k)) return aynisOnbellek.get(k);
        const c = k.cevaplar, kr = kisiKriterleri(k);
        const gorevMetni = gorevSatirlari([k]).map((s) => s.metin).join(" ");
        const ciktiMetni = [c.ciktilar, ...(c.giden_belgeler || []).map((r) => r?.belge), c.performans_gostergeleri].filter(metinVar).join(" ");
        const p = {
            amac: metinVar(c.rol_amaci) ? kelimeKumesi(c.rol_amaci) : null,
            gorev: gorevMetni.trim() ? kelimeKumesi(gorevMetni) : null,
            cikti: ciktiMetni.trim() ? kelimeKumesi(ciktiMetni) : null,
            yetki: (c.yetkiler || []).filter((y) => y !== "y_diger"),
            faktor: kr.faktorler, fiziksel: kr.fiziksel,
            egitim: kr.egitim, sertifika: kr.sertifikalar, sertifikaCevap: kr.sertifikaCevap
        };
        aynisOnbellek.set(k, p);
        return p;
    }
    const AYNIS_KRITERLERI = ["Amaç", "Çıktı / KPI", "Yetki / onay", "Koşullar", "Nitelikler"];
    function aynisTesti(a, b) {
        const x = aynisProfili(a), y = aynisProfili(b);
        // Eşikler 48 görüşmede aynı ünvanlı ve farklı departmanlı çiftlerin benzerlik dağılımına göre seçildi:
        // görev içeriği (Jaccard) aynı ünvanda medyan 0,17, farklı departmanda 0,06 (90. yüzdelik 0,13)
        const ortusme = (a, b) => { let o = 0; a.forEach((w) => { if (b.has(w)) o++; }); return o / Math.min(a.size, b.size); };
        const amacB = x.amac?.size && y.amac?.size ? ortusme(x.amac, y.amac) : null;
        const gorevB = x.gorev && y.gorev ? benzerlik(x.gorev, y.gorev) : null;
        const amac = amacB == null && gorevB == null ? null : (amacB ?? 0) >= 0.3 || (gorevB ?? 0) >= 0.13;
        const cikti = x.cikti && y.cikti ? benzerlik(x.cikti, y.cikti) >= 0.1 : null;
        const yetkiB = x.yetki.length || y.yetki.length ? kumeBenzerligi(x.yetki, y.yetki) : null;
        const yetki = yetkiB == null ? null : yetkiB >= 0.5;
        const faktorB = kumeBenzerligi(x.faktor, y.faktor);
        const fizikselYakin = x.fiziksel == null || y.fiziksel == null ? true : Math.abs(x.fiziksel - y.fiziksel) <= 25;
        const kosul = faktorB == null ? null : faktorB >= 0.5 && fizikselYakin;
        const sertB = x.sertifikaCevap && y.sertifikaCevap ? (kumeBenzerligi(x.sertifika, y.sertifika) ?? 1) : null;
        const nitelik = x.egitim == null || y.egitim == null ? null : x.egitim === y.egitim && (sertB == null || sertB >= 0.5);
        const durumlar = [amac, cikti, yetki, kosul, nitelik];
        const puan = durumlar.filter((d) => d === true).length;
        const bilinmeyen = durumlar.filter((d) => d == null).length;
        const sonuc = puan === 5 ? "Aynı iş" : puan >= 3 ? "Varyant" : puan + bilinmeyen >= 3 ? "Kesinleşmedi" : "Ayrı iş";
        return { durumlar, puan, bilinmeyen, sonuc };
    }
    const aynisIsaret = (d) => (d === true ? { t: "✓", h: "✓", s: "admin-sayi" } : d === false ? { t: "✗", h: "✗", s: "admin-sayi" } : { t: "?", h: '<span class="admin-not">?</span>', s: "admin-sayi" });
    const aynisSonucHucre = (r) => ({ t: r.sonuc, h: `<strong>${esc(r.sonuc)}</strong>${r.bilinmeyen ? ` <span class="admin-not">(${r.bilinmeyen} bilinmiyor)</span>` : ""}` });

    function degerlemeAynis(liste) {
        const unvanlar = degerlemeUnvanlari(liste);
        // Ünvan içi: her kişi çifti
        const icCiftler = [], ozet = [];
        unvanlar.filter((u) => u.kisiler.length >= 2).forEach((u) => {
            const ks = siraliKisiler(u.kisiler);
            const sonuclar = [];
            ks.forEach((a, i) => ks.slice(i + 1).forEach((b) => { const r = aynisTesti(a, b); sonuclar.push(r); icCiftler.push({ u, a, b, r }); }));
            const enDusuk = Math.min(...sonuclar.map((r) => r.puan));
            const karar = sonuclar.every((r) => r.sonuc === "Aynı iş") ? "Tek iş tanımı" : sonuclar.some((r) => r.sonuc === "Ayrı iş") ? "Ayrı işler olabilir; ayrıştırılmalı"
                : sonuclar.some((r) => r.sonuc === "Kesinleşmedi") ? "Veri eksik; görüşmede netleştirilmeli" : "Varyantlı tek iş tanımı";
            ozet.push([u.baslik, sayiHucresi(u.kisiler.length), sayiHucresi(sonuclar.length), { t: String(enDusuk), h: `${enDusuk}/5`, s: "admin-sayi" }, karar]);
        });
        // Farklı ünvanlar: aynı kademe ve departmanda 4/5 ve üstü → unvan standardizasyonu / aynı iş adayı
        const capraz = [];
        const kisiler = siraliKisiler(liste);
        kisiler.forEach((a, i) => kisiler.slice(i + 1).forEach((b) => {
            const ua = grupDegeri(a, "unvan_pozisyon"), ub = grupDegeri(b, "unvan_pozisyon");
            if (!ua || !ub || ua === ub || kademe(a) !== kademe(b) || grupDegeri(a, "departman") !== grupDegeri(b, "departman")) return;
            const r = aynisTesti(a, b);
            if (r.puan >= 4) capraz.push({ a, b, ua, ub, r });
        }));
        const ciftSatir = ({ a, b, r }, onEk) => [...onEk, kisiHucre(a), kisiHucre(b), ...r.durumlar.map(aynisIsaret), { t: String(r.puan), h: `${r.puan}/5`, s: "admin-sayi" }, aynisSonucHucre(r)];
        const ciftBaslik = ["Kişi 1", "Kişi 2", ...AYNIS_KRITERLERI, "Puan", "Sonuç"];
        const icSatirlar = icCiftler.sort((x, y) => karsilastir(x.u.baslik, y.u.baslik) || x.r.puan - y.r.puan).map((c) => ciftSatir(c, [c.u.baslik]));
        const caprazSatirlar = capraz.sort((x, y) => y.r.puan - x.r.puan || karsilastir(x.ua, y.ua)).map((c) => ciftSatir(c, [`${c.ua} ↔ ${c.ub}`]));
        const sayac = (s) => icCiftler.filter((c) => c.r.sonuc === s).length;
        return {
            html: `<div class="admin-vurgu-kutu">"Aynı iş" testi (F-02 13.3): amaç, çıktı / KPI, yetki / onay, koşullar ve zorunlu nitelikler karşılaştırılır.
                    <strong>5/5 aynı iş · 3–4 varyant · ≤2 ayrı iş.</strong> Ünvan içi ${icCiftler.length} çiftten ${sayac("Aynı iş")} aynı iş, ${sayac("Varyant")} varyant,
                    ${sayac("Ayrı iş")} ayrı iş, ${sayac("Kesinleşmedi")} veri eksik. Farklı ünvanlarda ${capraz.length} çift aynı işe benziyor.</div>
                <p class="admin-not">Otomatik ön testtir: amaç cümlesi ya da görev içeriği örtüşmesi, çıktı ve gösterge ifadeleri, işaretlenen yetkiler, ortam faktörleri ve fiziksel çaba,
                    asgari eğitim düzeyi ve sertifikalar karşılaştırılır. "?" bir tarafta veri olmadığını gösterir. Karar analist ve birinci yöneticiyle verilir;
                    aynı iş çıkan pozisyonlar tek iş tanımı ve tek değerleme dosyasıyla yürütülür.</p>
                ${altBaslik("Ünvan bazında karar", "en az 2 görüşmeli ünvanlar")}
                ${tabloHtml(["Ünvan", "Görüşme", "Karşılaştırılan çift", "En düşük puan", "Öneri"], ozet, "En az 2 görüşmeli ünvan yok.")}
                ${altBaslik("Ünvan içi karşılaştırma", "her kişi çifti")}
                ${tabloHtml(["Ünvan", ...ciftBaslik], icSatirlar, "Karşılaştırılacak çift yok.")}
                ${altBaslik("Farklı ünvanlarda aynı iş adayları", "aynı kademe ve departman, 4/5 ve üstü; unvan standardizasyonu için Ad Eşleme'ye bakın")}
                ${tabloHtml(["Ünvanlar", ...ciftBaslik], caprazSatirlar, "Aday yok.")}`,
            csv: csvVerisi(["Ünvan", ...ciftBaslik], icSatirlar)
        };
    }

    // ---- Teslim kontrolü: İş Analizi Uygulayıcı El Kitabı 10.13'teki 14 otomatik kontrolün eski forma uyanları ----
    // true = geçti, false = düzeltilmeli, null = bu formda uygulanmaz. Sorun yoksa TAMAM, varsa İNCELE.
    const TESLIM_KONTROLLERI = [
        { no: 1, ad: "Mükerrer kayıt yok", yap: "Aynı kişinin iki kaydı var; güncel olanı belirleyip fazlasını kaldırın" },
        { no: 2, ad: "Görev süreleri yazılı (v2.0: % zaman = 100)", yap: "Süresi ya da sıklığı olmayan görevleri rol sahibiyle tamamlayın" },
        { no: 3, ad: "En az 3 görev satırı", yap: "Görev dökümünü görüşmede genişletin" },
        { no: 4, ad: "Amaç cümlesi dolu", yap: "Amacı [fiil] + [ne / kim için] + [hangi sonuç için] formülüyle yazdırın" },
        { no: 5, ad: "Performans göstergesi ya da 'yok' kaydı", yap: "2.8'e gösterge ya da 'ölçülmüyor' cevabı girilmeli" },
        { no: 6, ad: "Çalışma yeri % = 100", yap: "4.5 yüzdelerinin toplamını düzeltin" },
        { no: 7, ad: "Yetkiler işaretli", yap: "3.7'de yetkiler işaretlenmeli ya da 2.2'de yetki yazılmalı" },
        { no: 8, ad: "Mevzuat / prosedür yazılı ya da 'yok'", yap: "7.3 boş kalmamalı ('yok' geçerli)" },
        { no: 9, ad: "Ortam ve iş kazası riski tam", yap: "4.6 ortamları ve iş kazası şiddet / sıklığı eksiksiz olmalı" },
        { no: 10, ad: "Rol sahibi beyanı (ad, tarih)", yap: "Formun son bölümündeki ad ve tarih alınmalı" },
        { no: 11, ad: "Yönetici doğrulaması", yap: "Eski formda yok; F-03 / F-02 13.2 ile birinci yöneticiye doğrulatın" },
        { no: 12, ad: "Analist: iş ailesi + kariyer hattı", yap: "Eski formda yok; analist önerisi ayrıca kaydedilir" },
        { no: 13, ad: "Kanıt matrisi tam (15) ve sınıflı", yap: "Değerleme Hazırlığı sekmesinde; görüşme verisi yalnız D sınıfıdır" },
        { no: 14, ad: "Eksik kanıtlı faktör yok", yap: "Değerleme Hazırlığı sekmesindeki eksik faktörleri tamamlayın" }
    ];
    function teslimKontrolu(k, mukerrer) {
        const c = k.cevaplar, y = isYuku(k);
        const gorevler = (c.gorevler || []).filter((g) => varMi(g.gorev));
        const yuzde = ["yuzde_masa", "yuzde_bolumler", "yuzde_mobil"].map((a) => sayiyaCevir(c[a])).filter((n) => !Number.isNaN(n));
        const dolu = (a) => String(c[a] ?? "").trim() !== "";
        const sonuc = [
            !mukerrer.has(k.id),
            gorevler.length > 0 && gorevler.every((g) => y.satirlar[(c.gorevler || []).indexOf(g)]?.aylik != null),
            gorevler.length >= 3,
            metinVar(c.rol_amaci),
            dolu("performans_olcum") && (String(c.performans_olcum).trim() === "Hayır" || metinVar(c.performans_gostergeleri) || metinVar(c.mevcut_performans)),
            yuzde.length > 0 && Math.abs(yuzde.reduce((a, b) => a + b, 0) - 100) <= 1,
            (c.yetkiler || []).length > 0 || metinVar(c.mevcut_yetkiler),
            dolu("politika_prosedur"),
            (c.ortamlar || []).length > 0 && !!c.risk_kaza_siddet && !!c.risk_kaza_siklik,
            dolu("imza_ad") && dolu("imza_tarih"),
            null, null, null, null
        ];
        return { sonuc, sorun: sonuc.filter((x) => x === false).length };
    }

    function tamamlamaTeslim(liste) {
        // Mükerrer: tüm kayıtlarda aynı ad (büyük/küçük harf ve Türkçe karakter farkı yok sayılır)
        const adSay = new Map();
        kayitlar.forEach((k) => { const a = adAnahtari(k.ad); if (a) adSay.set(a, (adSay.get(a) || 0) + 1); });
        const mukerrer = new Set(kayitlar.filter((k) => (adSay.get(adAnahtari(k.ad)) || 0) > 1).map((k) => k.id));
        const kisiler = siraliKisiler(liste).map((k) => ({ k, ...teslimKontrolu(k, mukerrer) })).sort((a, b) => b.sorun - a.sorun || karsilastir(a.k.ad, b.k.ad));
        const uygulanan = TESLIM_KONTROLLERI.filter((_, i) => kisiler.some((x) => x.sonuc.at(i) != null));
        const tamam = kisiler.filter((x) => !x.sorun).length;
        const basliklar = ["Kişi", "Ünvan", ...uygulanan.map((t) => String(t.no)), "Sorun", "Genel"];
        const satirlar = kisiler.map(({ k, sonuc, sorun }) => [kisiHucre(k), alanDegeri(k, "unvan_pozisyon") || "-",
            ...uygulanan.map((t) => aynisIsaret(sonuc.at(t.no - 1))), sayiHucresi(sorun),
            sorun ? { t: "İNCELE", h: "<strong>İNCELE</strong>" } : { t: "TAMAM", h: "TAMAM" }]);
        const sayimlar = TESLIM_KONTROLLERI.map((t, i) => {
            const d = kisiler.map((x) => x.sonuc.at(i));
            const uygun = d.some((x) => x != null);
            return [String(t.no), t.ad, uygun ? sayiHucresi(d.filter((x) => x === false).length) : { t: "", h: '<span class="admin-not">uygulanmaz</span>' }, t.yap];
        });
        return {
            html: `<div class="admin-vurgu-kutu">${kisiler.length} kayıttan <strong>${tamam}</strong> kayıt TAMAM, <strong>${kisiler.length - tamam}</strong> kayıt İNCELE.
                    Kontroller İş Analizi Uygulayıcı El Kitabı 10.13'teki 14 otomatik kontrolden eski forma uyanlardır; 11–14 bu formda uygulanmaz.</div>
                ${altBaslik("Kontroller", "✗ sayısı ve ne yapılacağı")}
                ${tabloHtml(["No", "Kontrol", "✗ kayıt", "✗ ise ne yapılır?"], sayimlar)}
                ${altBaslik("Kişi bazında", "✓ geçti · ✗ düzeltilmeli · sütun numaraları yukarıdaki kontrollerdir")}
                ${tabloHtml(basliklar, satirlar, "Kayıt yok.")}`,
            csv: csvVerisi(basliklar, satirlar)
        };
    }

    // ---- PDF dışı kişiler: formu PDF olarak indirilmez, adı diğer kişilerin PDF'lerinde görünmez.
    // Analizlerde ve kişi sayısında kalır. Sözlükte (_pdfDisi: { id: ad }) saklanır, sözlükle yedeklenir.
    const pdfDisiMi = (k) => {
        const d = sozluk._pdfDisi || {};
        return !!d[k.id] || Object.values(d).some((ad) => adAnahtari(ad) && adAnahtari(ad) === adAnahtari(k.ad));
    };
    function pdfDisiDegistir(k) {
        const d = { ...(sozluk._pdfDisi || {}) };
        if (pdfDisiMi(k)) Object.keys(d).forEach((id) => { if (id === k.id || adAnahtari(d[id]) === adAnahtari(k.ad)) delete d[id]; });
        else d[k.id] = k.ad;
        if (Object.keys(d).length) sozluk._pdfDisi = d; else delete sozluk._pdfDisi;
        sozlukYaz();
    }
    // PDF'e girecek kayıtlar: PDF dışı kişiler çıkarılır, adları diğer cevaplardan silinir
    function pdfKayitlari(liste) {
        const adlar = [...new Set(Object.values(sozluk._pdfDisi || {}).map(adAnahtari).filter(Boolean))];
        const desen = adlar.length ? new RegExp(adlar.map((a) => a.split(" ").map(trDesen).join("\\s+")).join("|"), "giu") : null;
        const temizle = (v) => (typeof v === "string" ? (desen ? v.replace(desen, "").replace(/\s{2,}/g, " ").replace(/^[\s,;\/-]+|[\s,;\/-]+$/g, "") : v)
            : Array.isArray(v) ? v.map(temizle) : v && typeof v === "object" ? Object.fromEntries(Object.entries(v).map(([a, b]) => [a, temizle(b)])) : v);
        const disarida = liste.filter(pdfDisiMi);
        return { kayitlar: liste.filter((k) => !pdfDisiMi(k)).map((k) => ({ form_tarihi: k.form_tarihi, cevaplar: temizle(k.cevaplar) })), disarida };
    }

    // ---- Kişi başına ayrı PDF, tek zip: yazdırma görünümü html2canvas ile çizilir, jsPDF ile A4 sayfalara bölünür ----
    // Sayfa sonları soru / tablo satırı sınırlarına denk getirilir; görüntü tabanlı PDF'tir (metin seçilemez).
    async function kisiPdfVerisi(kayit) {
        const sahne = document.createElement("div");
        sahne.className = "pdf-sahne";
        sahne.innerHTML = kayitYazdirmaHtml(kayit, { gorevDetay: true });
        document.body.appendChild(sahne);
        try {
            const W = sahne.offsetWidth, toplam = sahne.scrollHeight;
            const genislikMm = 186, yukseklikMm = 273; // A4, 12 mm kenar boşluğu
            const sayfaH = Math.floor((W * yukseklikMm) / genislikMm);
            const ust = sahne.getBoundingClientRect().top;
            const sinirlar = [...sahne.querySelectorAll("h2, .pv-item, .pv-gorev-detay, .pv-gorev-detay li, tbody tr:not(:first-child)")].map((el) => el.getBoundingClientRect().top - ust).filter((t) => t > 0).sort((a, b) => a - b);
            const olcek = 1.5; // yaklaşık 144 dpi: okunaklı, sayfa başı ~100 KB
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
            return pdf.output("arraybuffer");
        } finally {
            sahne.remove();
        }
    }

    async function kisiPdfZipIndir() {
        const { kayitlar: liste, disarida } = pdfKayitlari(siraliKisiler(filtreliKayitlar()));
        if (!liste.length) return;
        if (typeof html2canvas !== "function" || !window.jspdf?.jsPDF) { alert("PDF kütüphanesi yüklenemedi."); return; }
        const dugme = $("kisiPdfZipBtn");
        dugme.disabled = true;
        const eskiMetin = dugme.textContent;
        try {
            const zip = new PizZip();
            const adlar = new Set();
            for (let i = 0; i < liste.length; i++) {
                const kayit = liste[i];
                dugme.textContent = `PDF ${i + 1}/${liste.length}…`;
                mesajGoster(`PDF hazırlanıyor: ${i + 1} / ${liste.length} (${kayit.cevaplar.personel_ismi || ""})`);
                await new Promise((r) => setTimeout(r, 0));
                let ad = kayitDosyaAdi(kayit).replace(/\.json$/, "");
                for (let j = 2; adlar.has(ad); j++) ad = `${kayitDosyaAdi(kayit).replace(/\.json$/, "")}-${j}`;
                adlar.add(ad);
                zip.file(`${ad}.pdf`, await kisiPdfVerisi(kayit));
            }
            saveAs(zip.generate({ type: "blob", mimeType: "application/zip" }), `is-analizi-formlari-pdf-${liste.length}-kisi-${bugun()}.zip`);
            mesajGoster(`${liste.length} kişinin formu ayrı PDF olarak tek zip dosyasına indirildi (filtreler uygulandı${disarida.length ? `; PDF dışı: ${disarida.map((k) => k.ad).join(", ")}` : ""}).`);
        } finally {
            dugme.disabled = false;
            dugme.textContent = eskiMetin;
        }
    }

    const ANALIZLER = {
        yuk: [{ id: "kisi", ad: "Kişi bazında görev payları", fn: yukKisiAnalizi }, { id: "gorevler", ad: "Düzeltilen / hesaplanamayan görevler", fn: yukGorevAnalizi },
            { id: "birim", ad: "Birim özeti (zaman dağılımı)", fn: yukBirimAnalizi }],
        surec: [{ id: "akis", ad: "Bilgi akışı", fn: akisAnalizi }, { id: "tekrar", ad: "İş tekrarı", fn: tekrarAnalizi }, { id: "onay", ad: "Onay zinciri", fn: onayAnalizi }],
        risk: [{ id: "yedek", ad: "Yedeklilik", fn: yedekAnalizi }, { id: "hata", ad: "Hata ve kontrol boşluğu", fn: hataAnalizi }, { id: "yetki", ad: "Yetki uyumu", fn: yetkiAnalizi },
            { id: "netlik", ad: "Görev çakışması ve sorumluluk", fn: netlikAnalizi }],
        verim: [{ id: "otomasyon", ad: "Otomasyon potansiyeli", fn: otomasyonAnalizi }, { id: "profil", ad: "Görev profili", fn: profilAnalizi }, { id: "sistem", ad: "Sistem matrisi", fn: sistemAnalizi }],
        tanim: [{ id: "tanim", ad: "Görev tanımı taslağı", fn: tanimAnalizi }, { id: "isealim", ad: "İşe alım kriterleri", fn: iseAlimAnalizi }],
        degerleme: [{ id: "ozet", ad: "Kanıt durumu", fn: degerlemeOzet }, { id: "unvan", ad: "Faktör sinyalleri (ünvan)", fn: degerlemeUnvan },
            { id: "aynis", ad: "Aynı iş testi", fn: degerlemeAynis }],
        isanaliz: [{ id: "ozet", ad: "Özet", fn: isAnalizOzet }, { id: "gorev", ad: "Görev dağılımı (5.1, 5.4)", fn: isAnalizGorevDagilimi },
            { id: "ihtiyac", ad: "İhtiyaçlar ve koordinasyon (5.2, 5.3, 5.5)", fn: isAnalizIhtiyaclar },
            { id: "oneri", ad: "Öneriler ve engeller (5.10-5.12)", fn: isAnalizOneriler }, { id: "org", ad: "Organizasyon (5.13)", fn: isAnalizOrganizasyon }],
        yonrapor: [{ id: "yonetim", ad: "Yönetim raporu", fn: raporAnalizi }],
        tamamla: [{ id: "ozet", ad: "Eksik bilgiler", fn: tamamlamaOzet }, { id: "kisi", ad: "Kişi bazında", fn: tamamlamaKisi },
            { id: "gorusmeci", ad: "Görüşmeci takip listesi", fn: tamamlamaGorusmeci }, { id: "teslim", ad: "Teslim kontrolü (El Kitabı)", fn: tamamlamaTeslim }],
        org: [{ id: "yapi", ad: "1. Yapı (bölüm → departman)", fn: orgYapi }, { id: "kontrol", ad: "2. Kayıt kontrolü", fn: orgKontrol }],
        kosul: [{ id: "ozet", ad: "Bölüm kartı", fn: kosulOzet }, { id: "risk", ad: "Risk matrisi", fn: kosulRiskMatrisi }, { id: "ortam", ad: "Ortam koşulları", fn: kosulOrtam },
            { id: "sure", ad: "Çalışma süresi ve fiziksel yük", fn: kosulSure }, { id: "iyilestirme", ad: "İyileştirme listesi", fn: kosulIyilestirme }],
        iklim: [{ id: "ozet", ad: "Özet", fn: iklimOzet }, { id: "bildirim", ad: "Beyanlar", fn: iklimBildirimler }, { id: "gecen", ad: "Adı geçen kişiler", fn: iklimAdiGecenler },
            { id: "sosyal", ad: "Sosyal sorunlar (4.6.2)", fn: sosyalAnalizi }],
        performans: [{ id: "standart", ad: "Standart taslağı", fn: perfStandartAnalizi }, { id: "durum", ad: "Ölçüm durumu", fn: perfDurumAnalizi }],
        egitim: [{ id: "plan", ad: "Eğitim planı", fn: egitimPlaniAnalizi }, { id: "kisi", ad: "Kişi bazında", fn: egitimKisiAnalizi },
            { id: "hata", ad: "Hatalardan çıkan konular", fn: egitimHataAnalizi }, { id: "uyum", ad: "Uyum ve iç eğitmenler", fn: egitimUyumAnalizi }]
    };

    function analizSekmesiCiz(sekme, liste) {
        const tanimlar = ANALIZLER[sekme];
        const alt = tanimlar.find((a) => a.id === durum.altSekme[sekme]) || tanimlar[0];
        document.querySelector(`[data-alt-cipler="${sekme}"]`).innerHTML = tanimlar.map((a) =>
            `<button type="button" class="admin-cip-btn${a === alt ? " secili" : ""}" data-alt-sekme="${sekme}:${a.id}">${esc(a.ad)}</button>`).join("");
        let sonuc;
        try {
            sonuc = liste.length ? alt.fn(liste) : { html: `<p class="admin-bos-satir">Filtrelere uyan kişi yok.</p>`, csv: null };
        } catch (e) {
            console.error(e);
            sonuc = { html: `<p class="admin-mesaj uyari">Bu analiz hesaplanırken hata oluştu: ${esc(e.message)}</p>`, csv: null };
        }
        document.querySelector(`[data-analiz-icerik="${sekme}"]`).innerHTML = sonuc.html;
        durum.analizCsv[sekme] = sonuc.csv ? { ...sonuc.csv, ad: `analiz-${alt.id}-${bugun()}.csv` } : null;
        const csvBtn = document.querySelector(`[data-analiz-csv="${sekme}"]`);
        csvBtn.disabled = !sonuc.csv;
        csvBtn.title = sonuc.csv ? "" : "Bu görünüm için CSV yok";
    }

    // ---- kişi detayı ----
    function pdfDisiDugmesi(k) {
        const disi = pdfDisiMi(k);
        $("detayPdfDisiBtn").textContent = disi ? "PDF'e al" : "PDF'e alma";
        $("detayPdfDisiBtn").title = disi ? "Bu kişi PDF dışında; tıklayınca PDF çıktılarına geri alınır" : "Formu PDF olarak indirilmesin, adı diğer PDF'lerde görünmesin (analizlerde kalır)";
        $("detayPdfBtn").disabled = disi;
    }

    function detayAc(id) {
        const k = kayitlar.find((x) => x.id === id);
        if (!k) return;
        durum.detayId = id;
        const c = k.cevaplar;
        $("detayBaslik").textContent = k.ad;
        $("detayAlt").textContent = [alanDegeri(k, "unvan_pozisyon"), alanDegeri(k, "departman"),
            k.form_tarihi && `Form: ${tarihFormatlaTR(k.form_tarihi)}`, alanDegeri(k, "durum"), `Doluluk %${k.doluluk}`, `Dosya: ${k.kaynak}`,
            k.duzeltmeler?.length && `Panelde ${k.duzeltmeler.length} düzeltme`]
            .filter(Boolean).join(" · ");
        $("detayJsonBtn").textContent = k.duzeltmeler?.length ? "Düzeltilmiş JSON indir" : "JSON indir";
        pdfDisiDugmesi(k);
        detayIcerikCiz(k);
        const acikti = !$("detayModal").classList.contains("hidden");
        $("detayModal").classList.remove("hidden");
        if (!acikti) $("detayKapatBtn").focus();
        void c;
    }

    function detayIcerikCiz(k) {
        if (!k) return;
        const c = k.cevaplar;
        const duzen = durum.duzenle;
        $("detayIcerik").classList.toggle("admin-duzen", duzen);
        $("detayIcerik").innerHTML = (duzen
            ? `<p class="admin-mesaj uyari">Düzenleme modu: değişiklikler yalnızca bu paneldeki kopyaya kaydedilir; özgün JSON dosyası değişmez ve yapılan her düzeltme listelenir.</p>`
            : duzeltmeOzetiHtml(k))
            + IS_ANALIZI_SORULARI.map((b) => `<section class="admin-detay-bolum"><h3>${esc(b.baslik)}</h3>
            ${b.sorular.map((s) => `<div class="admin-detay-soru"><p class="admin-detay-etiket">${esc(s.etiket)}</p>${duzen ? duzenAlani(s, c) : detayCevap(s, c)}</div>`).join("")}</section>`).join("");
    }

    function detayCevap(soru, c) {
        const v = c[soru.id];
        if (bosMu(v)) return `<p class="admin-detay-bos">-</p>`;
        if (soru.tip === "tablo") {
            const hesap = soru.id === "gorevler" ? gorevYuzdeleri(v, c.haftalik_gun) : null;
            return `<div class="table-wrap"><table class="answer-table admin-tablo"><thead><tr>${soru.sutunlar.map((s) => `<th>${esc(s.baslik)}</th>`).join("")}${hesap ? "<th>Yüzde</th>" : ""}</tr></thead>
                <tbody>${v.map((satir, i) => `<tr>${soru.sutunlar.map((s) => `<td>${esc(tabloHucre(s, satir[s.id]))}</td>`).join("")}${hesap ? `<td class="admin-sayi">${hesap.yuzdeler[i] == null ? "-" : yuzdeMetni(hesap.yuzdeler[i])}</td>` : ""}</tr>`).join("")}</tbody></table></div>`;
        }
        return `<p class="admin-detay-cevap">${esc(cevapMetni(soru, v, c))}</p>`;
    }

    function detayKapat() {
        if (durum.duzenle && !confirm("Kaydedilmemiş düzenlemeler silinsin mi?")) return;
        if (durum.duzenle) duzenModu(false);
        $("detayModal").classList.add("hidden");
        durum.detayId = null;
    }

    // ---- panelde düzeltme ----
    // Düzeltmeler yalnızca paneldeki kopyaya yazılır. İlk düzeltmede özgün cevaplar saklanır,
    // her değişiklik kayda geçer; düzeltilmiş kayıt JSON olarak görüşme paneline geri yüklenebilir.
    const DEPO_ALANLARI = ["id", "form_tarihi", "durum", "guncellenmeTarihi", "olusturulmaTarihi", "sonBolum", "cevaplar", "kaynak",
        "orijinal", "orijinalTarih", "orijinalDurum", "duzeltmeler"];
    const depoKaydi = (k) => Object.fromEntries(DEPO_ALANLARI.filter((a) => k[a] !== undefined).map((a) => [a, k[a]]));
    const kopya = (v) => JSON.parse(JSON.stringify(v ?? null));
    const metinKisalt = (m, n = 160) => (String(m).length > n ? `${String(m).slice(0, n - 1)}…` : String(m));
    const GOREV_BOS_DETAY = { d_gelen: [], d_giden: [], d_girdi24: [], d_girdi27: [], d_sistem: [], d_cikti: [], d_kontrol_var: "", d_kontrol: [], d_iskontrol: [] };

    const secenekListesi = (soru) => (soru.secenekler || []).map((s) => (typeof s === "string" ? { deger: s, etiket: s } : s));

    function secimHtml(soru, deger, nitelik) {
        const ops = secenekListesi(soru);
        // Seçeneklerde olmayan eski bir değer kaybolmasın
        if (deger && !ops.some((o) => o.deger === deger)) ops.push({ deger, etiket: deger });
        return `<select class="input" ${nitelik}><option value="">(boş)</option>${ops.map((o) =>
            `<option value="${esc(o.deger)}" ${o.deger === deger ? "selected" : ""}>${esc(o.etiket)}</option>`).join("")}</select>`;
    }

    function duzenHucre(sutun, deger) {
        const etiket = `data-sutun="${sutun.id}" aria-label="${esc(sutun.baslik)}"`;
        if (sutun.tip === "onay") {
            const isaretli = Array.isArray(deger) ? deger.includes("X") : deger === "X";
            return `<input type="checkbox" ${etiket} ${isaretli ? "checked" : ""}>`;
        }
        if (sutun.tip === "secim") return secimHtml(sutun, deger, etiket);
        // Uzun metin birkaç satırda görünsün
        const satir = Math.min(5, Math.max(1, Math.ceil(String(deger ?? "").length / 38)));
        return `<textarea class="input admin-duzen-hucre" rows="${satir}" ${etiket}>${esc(deger ?? "")}</textarea>`;
    }

    const tabloSatiri = (soru, satir, kimlik) => `<tr data-satir="${kimlik}">${soru.sutunlar.map((s) => `<td>${duzenHucre(s, satir[s.id])}</td>`).join("")}
        <td><button type="button" class="button ghost small" data-satir-sil title="Satırı sil" aria-label="Satırı sil">✕</button></td></tr>`;

    function duzenAlani(soru, c) {
        const v = c[soru.id];
        const ad = `data-alan="${soru.id}"`;
        switch (soru.tip) {
            case "textarea":
                return `<textarea class="input" rows="3" ${ad}>${esc(v ?? "")}</textarea>`;
            case "liste":
                return `<textarea class="input" rows="3" ${ad} placeholder="Her satıra bir madde">${esc((Array.isArray(v) ? v : []).join("\n"))}</textarea>`;
            case "secim":
                return secimHtml(soru, v, ad);
            case "onay":
                return `<div class="admin-duzen-onay" ${ad}>${secenekListesi(soru).map((o) => `<label class="check-item"><input type="checkbox" value="${esc(o.deger)}"
                    ${(Array.isArray(v) ? v : []).includes(o.deger) ? "checked" : ""}><span>${esc(o.etiket)}</span></label>`).join("")}</div>`;
            case "tablo":
                return `<div class="table-wrap"><table class="answer-table admin-duzen-tablo" ${ad}>
                    <thead><tr>${soru.sutunlar.map((s) => `<th>${esc(s.baslik)}</th>`).join("")}<th></th></tr></thead>
                    <tbody>${(Array.isArray(v) ? v : []).map((r, i) => tabloSatiri(soru, r || {}, i)).join("")}</tbody></table></div>
                    <button type="button" class="button ghost small" data-satir-ekle="${soru.id}">+ Satır ekle</button>`;
            case "matris":
                return `${detayCevap(soru, c)}<p class="admin-not">Bu alan panelde düzenlenmez; görüşme formundan değiştirin.</p>`;
            default:
                return `<input class="input" type="text" ${ad} value="${esc(v ?? "")}">`;
        }
    }

    function duzenDegeri(soru, kutu, eski) {
        const el = kutu.querySelector(`[data-alan="${soru.id}"]`);
        if (!el) return eski;
        if (soru.tip === "liste") return el.value.split("\n").map((s) => s.trim()).filter(Boolean);
        if (soru.tip === "onay") return [...el.querySelectorAll("input:checked")].map((i) => i.value);
        if (soru.tip === "tablo") {
            const eskiSatirlar = Array.isArray(eski) ? eski : [];
            return [...el.querySelectorAll("tbody tr")].map((tr) => {
                const yeni = tr.dataset.satir === "yeni";
                // Var olan satır kopyalanır: formda olup tabloda görünmeyen alanlar (görev detayları) korunur
                const satir = yeni ? (soru.id === "gorevler" ? kopya(GOREV_BOS_DETAY) : {}) : kopya(eskiSatirlar[Number(tr.dataset.satir)]) || {};
                soru.sutunlar.forEach((s) => {
                    const g = tr.querySelector(`[data-sutun="${s.id}"]`);
                    if (s.tip === "onay") {
                        const once = satir[s.id];
                        satir[s.id] = typeof once === "string" ? (g.checked ? "X" : "") : (g.checked ? ["X"] : []);
                    } else satir[s.id] = g.value;
                });
                return satir;
            });
        }
        return el.value;
    }

    // Görünür içerik aynıysa (satır sonu, boşluk, "X" yazımı) değişiklik sayılmaz
    function karsilastirmaHali(soru, v) {
        const metin = (x) => String(x ?? "").replace(/\r\n/g, "\n").trim();
        if (soru.tip === "tablo") return JSON.stringify((Array.isArray(v) ? v : []).map((r) => soru.sutunlar.map((s) => metin(tabloHucre(s, r?.[s.id])))));
        if (Array.isArray(v) || soru.tip === "liste" || soru.tip === "onay") return JSON.stringify((Array.isArray(v) ? v : []).map(metin));
        return JSON.stringify(metin(v));
    }

    // Tablo değişikliği satır satır: "4. satır (Yüklenecek ürünler…): Adet "5" → "1"", silinen ve eklenen satırlar
    function tabloFarki(soru, eski, yeni, kaynaklar) {
        const metin = (x) => String(x ?? "").replace(/\r\n/g, "\n").trim();
        const hucreler = (r) => soru.sutunlar.map((s) => metin(tabloHucre(s, r?.[s.id])));
        const ozet = (r) => metinKisalt(hucreler(r).filter(Boolean).join(" | ") || "(boş satır)", 60);
        const eskiler = Array.isArray(eski) ? eski : [];
        const kalan = new Set(kaynaklar.filter((x) => x !== "yeni").map(Number));
        const parcalar = [];
        eskiler.forEach((r, i) => { if (!kalan.has(i)) parcalar.push(`${i + 1}. satır silindi: ${ozet(r)}`); });
        kaynaklar.forEach((kaynak, j) => {
            const r = yeni[j];
            if (kaynak === "yeni") { parcalar.push(`Yeni satır: ${ozet(r)}`); return; }
            const o = eskiler[Number(kaynak)];
            const fark = soru.sutunlar.filter((s) => metin(tabloHucre(s, o?.[s.id])) !== metin(tabloHucre(s, r[s.id])))
                .map((s) => `${s.baslik}: "${metinKisalt(metin(tabloHucre(s, o?.[s.id])) || "boş", 40)}" → "${metinKisalt(metin(tabloHucre(s, r[s.id])) || "boş", 40)}"`);
            if (fark.length) parcalar.push(`${Number(kaynak) + 1}. satır (${metinKisalt(hucreler(o)[0] || "-", 40)}): ${fark.join(", ")}`);
        });
        return parcalar;
    }

    async function kaydiGuncelle(depo) {
        kayitlar = kayitlar.map((x) => (x.id === depo.id ? turet(depo) : x));
        if (dbKullanilabilir) {
            try { await dbYaz([depo]); } catch (e) { dbKullanilabilir = false; mesajGoster("Tarayıcı deposuna yazılamadı; düzeltme sayfa kapanınca silinir.", true); }
        }
        ciz();
    }

    function duzenModu(acik) {
        durum.duzenle = acik;
        ["detayDuzenleBtn", "detayJsonBtn", "detayWordBtn", "detayPdfBtn", "detayPdfDisiBtn", "detayKaldirBtn"].forEach((id) => $(id).classList.toggle("hidden", acik));
        ["detayKaydetBtn", "detayVazgecBtn"].forEach((id) => $(id).classList.toggle("hidden", !acik));
        if (durum.detayId) detayIcerikCiz(kayitlar.find((x) => x.id === durum.detayId));
        $(acik ? "detayKaydetBtn" : "detayDuzenleBtn").focus();
    }

    async function duzeltmeyiKaydet() {
        const k = kayitlar.find((x) => x.id === durum.detayId);
        if (!k) return;
        const kutu = $("detayIcerik");
        const yeniCevaplar = { ...k.cevaplar };
        const degisen = [];
        SORULAR.forEach((s) => {
            if (s.tip === "matris") return;
            const eski = k.cevaplar[s.id];
            const yeni = duzenDegeri(s, kutu, eski);
            if (karsilastirmaHali(s, eski) === karsilastirmaHali(s, yeni)) return;
            yeniCevaplar[s.id] = yeni;
            const kayit = { alan: s.id, etiket: kisaEtiket(s), eski: metinKisalt(cevapMetni(s, eski, k.cevaplar)), yeni: metinKisalt(cevapMetni(s, yeni, yeniCevaplar)) };
            if (s.tip === "tablo") {
                const kaynaklar = [...kutu.querySelectorAll(`[data-alan="${s.id}"] tbody tr`)].map((tr) => tr.dataset.satir);
                kayit.fark = tabloFarki(s, eski, yeni, kaynaklar);
            }
            degisen.push(kayit);
        });
        if (!degisen.length) { duzenModu(false); return; }
        const tarih = new Date().toISOString();
        const depo = {
            ...depoKaydi(k),
            orijinal: k.orijinal || kopya(k.cevaplar),
            orijinalTarih: k.orijinal ? k.orijinalTarih : k.guncellenmeTarihi,
            cevaplar: yeniCevaplar,
            // Güncellenme tarihi ilerler: eski JSON tekrar yüklenirse düzeltmenin üstüne yazmaz
            guncellenmeTarihi: tarih,
            duzeltmeler: [...(k.duzeltmeler || []), ...degisen.map((d) => ({ ...d, tarih }))]
        };
        await kaydiGuncelle(depo);
        duzenModu(false);
        detayAc(depo.id);
        mesajGoster(`${turet(depo).ad}: ${degisen.length} alan düzeltildi (${degisen.map((d) => d.etiket).slice(0, 3).join(", ")}${degisen.length > 3 ? " …" : ""}).`);
    }

    async function duzeltmeleriGeriAl() {
        const k = kayitlar.find((x) => x.id === durum.detayId);
        if (!k?.orijinal) return;
        if (!confirm(`${k.ad} için ${k.duzeltmeler.length} düzeltmenin tümü geri alınsın mı? Özgün cevaplar geri yüklenir.`)) return;
        const depo = depoKaydi(k);
        depo.cevaplar = k.orijinal;
        depo.guncellenmeTarihi = k.orijinalTarih || "";
        if (k.orijinalDurum) depo.durum = k.orijinalDurum;
        delete depo.orijinal;
        delete depo.orijinalTarih;
        delete depo.orijinalDurum;
        delete depo.duzeltmeler;
        await kaydiGuncelle(depo);
        detayAc(depo.id);
        mesajGoster(`${turet(depo).ad}: düzeltmeler geri alındı.`);
    }

    // Görüşme panelinin JSON biçimi (orada "JSON Yükle" ile içe aktarılabilir)
    function disaAktarim(k) {
        return {
            form_tarihi: k.form_tarihi,
            durum: k.durum,
            cevaplar: k.cevaplar,
            ...(k.sonBolum ? { sonBolum: k.sonBolum } : {}),
            ...(String(k.id).startsWith("dosya:") ? {} : { id: k.id }),
            ...(k.olusturulmaTarihi ? { olusturulmaTarihi: k.olusturulmaTarihi } : {}),
            guncellenmeTarihi: k.guncellenmeTarihi || new Date().toISOString()
        };
    }

    // Toplu yedek: görüşme panelinin biçimi + "panel" alanında düzeltme geçmişi ve kaynak dosya adı.
    // Görüşme paneli "panel" alanını yok sayar; analiz paneline geri yüklenince düzeltmeler geri gelir.
    function yedekKaydi(k) {
        return {
            ...disaAktarim(k),
            id: k.id,
            panel: {
                kaynak: k.kaynak,
                ...(k.duzeltmeler?.length ? { orijinal: k.orijinal, orijinalTarih: k.orijinalTarih || "", ...(k.orijinalDurum ? { orijinalDurum: k.orijinalDurum } : {}), duzeltmeler: k.duzeltmeler } : {})
            }
        };
    }

    const dosyaAdiParcasi = (m) => siklikNormal(m).replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "") || "kayit";

    function jsonIndir(ad, veri) {
        saveAs(new Blob([JSON.stringify(veri, null, 2)], { type: "application/json" }), ad);
    }

    function duzeltmeOzetiHtml(k) {
        if (!k.duzeltmeler?.length) return "";
        return `<section class="admin-duzeltme-ozet">
            <div class="admin-duzeltme-ust"><h3>Panelde yapılan düzeltmeler (${k.duzeltmeler.length})</h3>
                <button type="button" class="button ghost small" data-geri-al>Tümünü geri al</button></div>
            <p class="admin-not">Özgün JSON dosyası değişmedi. Düzeltilmiş hali "JSON indir" ile alıp görüşme paneline yükleyebilirsiniz.</p>
            ${tabloHtml(["Alan", "Değişiklik", "Tarih"], [...k.duzeltmeler].reverse().map((d) =>
                [d.etiket, d.fark ? d.fark.join("\n") : `"${d.eski || "boş"}" → "${d.yeni || "boş"}"`,
                    new Date(d.tarih).toLocaleString("tr-TR", { dateStyle: "short", timeStyle: "short" })]))}
        </section>`;
    }



    // ---- CSV ----
    function csvIndir(ad, basliklar, satirlar) {
        const hucre = (v) => `"${String(v ?? "").replaceAll('"', '""')}"`;
        // Türkçe Excel ; ayırıcı ve BOM ile açar
        const metin = "﻿" + [basliklar, ...satirlar].map((s) => s.map(hucre).join(";")).join("\r\n");
        const blob = new Blob([metin], { type: "text/csv;charset=utf-8" });
        const link = document.createElement("a");
        link.href = URL.createObjectURL(blob);
        link.download = ad;
        link.click();
        setTimeout(() => URL.revokeObjectURL(link.href), 1000);
    }

    const bugun = () => new Date().toISOString().slice(0, 10);

    // ---- olaylar ----
    $("dosyaInput").addEventListener("change", async (e) => { await dosyalariYukle(e.target.files); e.target.value = ""; });
    $("klasorInput").addEventListener("change", async (e) => { await dosyalariYukle(e.target.files); e.target.value = ""; });

    let suruklemeSayac = 0;
    document.addEventListener("dragenter", (e) => {
        if (![...(e.dataTransfer?.types || [])].includes("Files")) return;
        suruklemeSayac++;
        $("suruklemeKatman").classList.remove("hidden");
    });
    document.addEventListener("dragleave", () => {
        suruklemeSayac = Math.max(0, suruklemeSayac - 1);
        if (!suruklemeSayac) $("suruklemeKatman").classList.add("hidden");
    });
    document.addEventListener("dragover", (e) => e.preventDefault());
    // Sürükle-bırak: dosyalar ve klasörler (alt klasörler dahil) taranır, içindeki JSON'lar alınır
    function girdiOku(girdi, toplanan) {
        if (girdi.isFile) {
            if (!/\.json$/i.test(girdi.name) || girdi.name.startsWith(".")) return Promise.resolve();
            return new Promise((tamam) => girdi.file((f) => {
                f.yol = girdi.fullPath.replace(/^\//, "");
                toplanan.push(f);
                tamam();
            }, () => tamam()));
        }
        if (!girdi.isDirectory) return Promise.resolve();
        const okuyucu = girdi.createReader();
        // readEntries her çağrıda en fazla ~100 girdi döndürür; boş dönene kadar okunur
        const parti = () => new Promise((tamam) => okuyucu.readEntries(tamam, () => tamam([])));
        return (async () => {
            for (let liste = await parti(); liste.length; liste = await parti()) {
                await Promise.all(liste.map((g) => girdiOku(g, toplanan)));
            }
        })();
    }

    document.addEventListener("drop", async (e) => {
        e.preventDefault();
        suruklemeSayac = 0;
        $("suruklemeKatman").classList.add("hidden");
        const dt = e.dataTransfer;
        if (!dt) return;
        // Girdiler await'ten önce alınmalı: olay bitince dataTransfer boşalır
        const girdiler = [...(dt.items || [])].filter((i) => i.kind === "file").map((i) => i.webkitGetAsEntry?.()).filter(Boolean);
        if (!girdiler.length) {
            if (dt.files?.length) await dosyalariYukle(dt.files);
            return;
        }
        const klasorVar = girdiler.some((g) => g.isDirectory);
        if (klasorVar) mesajGoster("Klasör taranıyor…");
        const toplanan = [];
        await Promise.all(girdiler.map((g) => girdiOku(g, toplanan)));
        if (!toplanan.length) {
            mesajGoster(klasorVar ? "Bırakılan klasörde JSON dosyası bulunamadı." : "Bırakılanlar arasında JSON dosyası yok.", true);
            return;
        }
        await dosyalariYukle(toplanan);
    });

    $("temizleBtn").addEventListener("click", async () => {
        if (!confirm(`Paneldeki ${kayitlar.length} kişinin tamamı kaldırılsın mı? (JSON dosyalarınıza ve görüşme paneline dokunulmaz)`)) return;
        kayitlar = [];
        if (dbKullanilabilir) { try { await dbTemizle(); } catch (e) { /* bellekten zaten silindi */ } }
        mesajGoster("Paneldeki tüm kayıtlar kaldırıldı.");
        ciz();
    });

    $("aramaInput").addEventListener("input", (e) => { durum.arama = e.target.value; durum.secilenDeger = null; ciz(); });
    $("filtreSecimleri").addEventListener("change", (e) => {
        const alan = e.target.dataset.filtre;
        if (!alan) return;
        durum.filtre[alan] = e.target.value;
        durum.secilenDeger = null;
        ciz();
    });
    $("filtreTemizleBtn").addEventListener("click", () => {
        Object.keys(durum.filtre).forEach((k) => { durum.filtre[k] = ""; });
        durum.arama = "";
        durum.secilenDeger = null;
        $("aramaInput").value = "";
        ciz();
    });

    document.querySelector(".admin-sekmeler").addEventListener("click", (e) => {
        const btn = e.target.closest("[data-sekme]");
        if (!btn) return;
        durum.sekme = btn.dataset.sekme;
        document.querySelectorAll(".admin-sekme").forEach((b) => {
            b.classList.toggle("aktif", b === btn);
            b.setAttribute("aria-selected", b === btn ? "true" : "false");
        });
        document.querySelectorAll("[data-sekme-panel]").forEach((p) => p.classList.toggle("hidden", p.dataset.sekmePanel !== durum.sekme));
        ciz();
    });

    $("kisiTablo").addEventListener("click", (e) => {
        const sirala = e.target.closest("[data-sirala]");
        if (sirala) {
            const alan = sirala.dataset.sirala;
            durum.sirala = { alan, yon: durum.sirala.alan === alan ? -durum.sirala.yon : 1 };
            ciz();
        }
    });

    // Tabloda düzenleme
    $("tabloDuzenBtn").addEventListener("click", () => tabloDuzenModu(true));
    $("duzenVazgecBtn").addEventListener("click", () => tabloDuzenModu(false));
    $("duzenKaydetBtn").addEventListener("click", () => tabloDuzenKaydet().catch((e) => alert("Kaydedilemedi: " + e.message)));
    $("duzenAlanSec").innerHTML = DUZEN_ALANLARI.map((a) => `<option value="${a.id}">${esc(a.ad)}</option>`).join("");
    const topluDegerAlani = () => {
        const a = DUZEN_ALANLARI.find((x) => x.id === $("duzenAlanSec").value);
        $("duzenDegerSar").innerHTML = a.secenekler
            ? `<select id="duzenDeger" class="input" aria-label="Yeni değer">${a.secenekler.map(([d, ad]) => `<option value="${esc(d)}">${esc(ad)}</option>`).join("")}</select>`
            : `<input id="duzenDeger" class="input" list="duzenListe-${a.id}" placeholder="Yeni değer (boş bırakılırsa alan silinir)" aria-label="Yeni değer">`;
    };
    topluDegerAlani();
    $("duzenAlanSec").addEventListener("change", topluDegerAlani);
    $("duzenUygulaBtn").addEventListener("click", () => {
        const alan = $("duzenAlanSec").value;
        const deger = $("duzenDeger").value;
        const gorunen = new Set(filtreliKayitlar().map((k) => k.id));
        const hedef = [...durum.duzenSecili].filter((id) => gorunen.has(id));
        if (!hedef.length) { alert("Önce tablodan satır seçin."); return; }
        hedef.forEach((id) => taslakAyarla(id, alan, deger));
        ciz();
    });
    $("kisiTablo").addEventListener("input", (e) => {
        const g = e.target.closest("[data-duzen-alan]");
        if (!g) return;
        taslakAyarla(g.dataset.duzenId, g.dataset.duzenAlan, g.value);
        const k = kayitlar.find((x) => x.id === g.dataset.duzenId);
        g.classList.toggle("admin-degisti", !!(durum.duzenTaslak[g.dataset.duzenId] && g.dataset.duzenAlan in durum.duzenTaslak[g.dataset.duzenId]));
        g.title = g.classList.contains("admin-degisti") && k ? `Önceki: ${kayitDegeri(k, g.dataset.duzenAlan) || "boş"}` : "";
        duzenAraciniGuncelle();
    });
    $("kisiTablo").addEventListener("change", (e) => {
        const sec = e.target.closest("[data-duzen-sec]");
        if (sec) { if (sec.checked) durum.duzenSecili.add(sec.dataset.duzenSec); else durum.duzenSecili.delete(sec.dataset.duzenSec); duzenAraciniGuncelle(); return; }
        if (e.target.closest("[data-duzen-hepsi]")) {
            const ids = siraliKisiler(filtreliKayitlar()).map((k) => k.id);
            if (e.target.checked) ids.forEach((id) => durum.duzenSecili.add(id)); else ids.forEach((id) => durum.duzenSecili.delete(id));
            ciz();
            return;
        }
        const g = e.target.closest("select[data-duzen-alan]");
        if (g) { taslakAyarla(g.dataset.duzenId, g.dataset.duzenAlan, g.value); g.classList.toggle("admin-degisti", !!(durum.duzenTaslak[g.dataset.duzenId] && g.dataset.duzenAlan in durum.duzenTaslak[g.dataset.duzenId])); duzenAraciniGuncelle(); }
    });
    window.addEventListener("beforeunload", (e) => { if (durum.tabloDuzen && taslakSayisi()) { e.preventDefault(); e.returnValue = ""; } });

    $("soruSecim").addEventListener("change", (e) => { durum.soruId = e.target.value; durum.secilenDeger = null; ciz(); });
    $("bosGizle").addEventListener("change", (e) => { durum.bosGizle = e.target.checked; ciz(); });
    $("soruIcerik").addEventListener("click", (e) => {
        const bar = e.target.closest("[data-deger]");
        if (bar) {
            durum.secilenDeger = durum.secilenDeger === bar.dataset.deger ? null : bar.dataset.deger;
            ciz();
            return;
        }
        if (e.target.closest("[data-secim-temizle]")) { durum.secilenDeger = null; ciz(); }
    });

    // Satıra tıklama / Enter -> kişi detayı (her iki tablo)
    document.querySelector("main").addEventListener("click", (e) => {
        const link = e.target.closest("[data-kisi-ac]");
        if (link) { detayAc(link.dataset.kisiAc); return; }
        // Karşılaştırma satırı: o gruba filtrele ve kişiler sekmesine geç
        const grup = e.target.closest("[data-grup-filtre]");
        if (grup) {
            const alan = $("grupAlan").value;
            durum.filtre[alan] = grup.dataset.grupFiltre === "(boş)" ? "" : grup.dataset.grupFiltre;
            document.querySelector('[data-sekme="kisiler"]').click();
            return;
        }
        const duzenleAc = e.target.closest("[data-duzenle-ac]");
        if (duzenleAc) { detayAc(duzenleAc.dataset.duzenleAc); duzenModu(true); return; }
        const isealGrup = e.target.closest("[data-iseal-grup]");
        if (isealGrup) { durum.iseAlimGrup = isealGrup.dataset.isealGrup; durum.iseAlimSecim = null; ciz(); return; }
        const isealAc = e.target.closest("[data-iseal-ac]");
        if (isealAc) {
            durum.iseAlimSecim = isealAc.dataset.isealAc;
            ciz();
            document.querySelector(".admin-iseal-profil")?.scrollIntoView({ behavior: "smooth", block: "start" });
            return;
        }
        const sozlukAlan = e.target.closest("[data-sozluk-alan]");
        if (sozlukAlan) { durum.sozlukAlan = sozlukAlan.dataset.sozlukAlan; ciz(); return; }
        const esle = e.target.closest("[data-sozluk-esle]");
        if (esle) { sozlukBirlestir(durum.sozlukAlan, esle.dataset.sozlukEsle, esle.dataset.hedef); sozlukYaz(); ciz(); return; }
        const kaldir = e.target.closest("[data-sozluk-kaldir]");
        if (kaldir) { sozlukAyarla(durum.sozlukAlan, kaldir.dataset.sozlukKaldir, ""); sozlukYaz(); ciz(); return; }
        const yoksay = e.target.closest("[data-sozluk-yoksay]");
        if (yoksay) {
            sozluk._yoksay = { ...(sozluk._yoksay || {}) };
            sozluk._yoksay[durum.sozlukAlan] = [...new Set([...(sozluk._yoksay[durum.sozlukAlan] || []), yoksay.dataset.sozlukYoksay])];
            sozlukYaz();
            ciz();
            return;
        }
        const tur = e.target.closest("[data-kalite-tur]");
        if (tur) { durum.kaliteTur = durum.kaliteTur === tur.dataset.kaliteTur ? null : tur.dataset.kaliteTur; ciz(); return; }
        const alt = e.target.closest("[data-alt-sekme]");
        if (alt) { const [sekme, id] = alt.dataset.altSekme.split(":"); durum.altSekme[sekme] = id; ciz(); return; }
        const analizCsv = e.target.closest("[data-analiz-csv]");
        if (analizCsv) {
            const v = durum.analizCsv[analizCsv.dataset.analizCsv];
            if (v) csvIndir(v.ad, v.basliklar, v.satirlar);
            return;
        }
        if (e.target.closest("[data-rd-ekle]")) {
            const panel = e.target.closest("[data-rd-panel]");
            const kisi = panel.querySelector("[data-rd-kisi]").value.trim(), tur = panel.querySelector("[data-rd-tur]").value, hedef = panel.querySelector("[data-rd-hedef]").value.trim();
            if (!kisi || (tur !== "tepe" && !hedef)) { alert("Kişi ve amir adını yazın."); return; }
            const d = raporDuzeltmeleri(), a = adAnahtari(kisi);
            d.adlar[a] = kisi;
            if (tur === "esle") { d.esle[a] = hedef; delete d.ust[a]; }
            else { d.ust[a] = tur === "tepe" ? [] : hedef.split(/\s*,\s*/).filter(Boolean); delete d.esle[a]; }
            durum.raporDuzAcik = true;
            raporDuzeltmeYaz(d);
            ciz();
            return;
        }
        const rdSil = e.target.closest("[data-rd-sil]");
        if (rdSil) {
            const [tur, a] = rdSil.dataset.rdSil.split("|");
            const d = raporDuzeltmeleri();
            delete d[tur][a];
            if (!d.ust[a] && !d.esle[a]) delete d.adlar[a];
            durum.raporDuzAcik = true;
            raporDuzeltmeYaz(d);
            ciz();
            return;
        }
        const agacGorunum = e.target.closest("[data-agac-gorunum]");
        if (agacGorunum) { durum.agacGorunum = agacGorunum.dataset.agacGorunum; ciz(); return; }
        if (e.target.closest("[data-tanim-word]")) { tanimWordIndir(); return; }
        if (e.target.closest("[data-deger-word]")) { degerlemeWordIndir(false); return; }
        if (e.target.closest("[data-deger-toplu]")) { degerlemeWordIndir(true); return; }
        if (e.target.closest("[data-org-sorunlu]")) { durum.orgSorunlu = !durum.orgSorunlu; ciz(); return; }
        if (e.target.closest("[data-yapi-onerileri]")) {
            const { birimler, bilgi } = etkinYapi();
            sozluk._yapi = { ...(sozluk._yapi || {}) };
            birimler.forEach((x) => { if (!sozluk._yapi[x.key]) { const b = bilgi(x.ad); sozluk._yapi[x.key] = { tur: b.tur, ust: b.ust }; } });
            sozlukYaz();
            mesajGoster("Önerilen yapı kaydedildi; artık elle değiştirdiğiniz gibi korunur.");
            ciz();
            return;
        }
        if (e.target.closest("[data-yapi-sifirla]")) {
            if (sozluk._yapi && confirm("Organizasyon yapısı tanımı silinsin mi? Panel önerisine döner; kayıtlara yapılmış düzeltmeler etkilenmez.")) {
                delete sozluk._yapi;
                sozlukYaz();
                ciz();
            }
            return;
        }
        const orgUygula = e.target.closest("[data-org-uygula]");
        if (orgUygula) {
            const tr = orgUygula.closest("tr");
            const k = kayitlar.find((x) => x.id === orgUygula.dataset.orgUygula);
            if (k) birimDuzeltmeleriniUygula([{ k, bolum: tr.querySelector("[data-org-bolum]").value, departman: tr.querySelector("[data-org-departman]").value }]);
            return;
        }
        if (e.target.closest("[data-org-toplu]")) {
            const satirlar = [...document.querySelectorAll("[data-org-satir]")].map((tr) => ({
                k: kayitlar.find((x) => x.id === tr.dataset.orgSatir),
                bolum: tr.querySelector("[data-org-bolum]").value.trim(),
                departman: tr.querySelector("[data-org-departman]").value.trim()
            })).filter((s) => s.k && s.bolum && s.departman
                && (s.bolum !== String(s.k.cevaplar.bolum ?? "").trim() || s.departman !== String(s.k.cevaplar.departman ?? "").trim()));
            if (satirlar.length && confirm(`${satirlar.length} kişinin bölüm / departman cevabı tablodaki değerlerle düzeltilsin mi? (Kişi detayından geri alınabilir.)`)) birimDuzeltmeleriniUygula(satirlar);
            return;
        }
        const esik = e.target.closest("[data-tamamlama-esik]");
        if (esik) { durum.tamamlamaEsik = Number(esik.dataset.tamamlamaEsik); ciz(); return; }
        if (e.target.closest("[data-takip-word]")) { takipWordIndir(); return; }
        if (e.target.closest("[data-rapor-word]")) { raporWordIndir(); return; }
        if (e.target.closest("[data-rapor-yazdir]")) { raporYazdir(); return; }
        if (e.target.closest("[data-rapor-pptx]")) { sunumIndir().catch((h) => alert("Sunum oluşturulamadı: " + h.message)); return; }
        const logoSil = e.target.closest("[data-sunum-logo-sil]");
        if (logoSil) {
            const a = sunumAyari();
            if (a.logolar) delete a.logolar[logoSil.dataset.sunumLogoSil];
            durum.sunumAyarAcik = true;
            if (sunumAyarYaz(a)) ciz();
            return;
        }
        if (e.target.closest("[data-iklim-anonim]")) { durum.iklimAnonim = !durum.iklimAnonim; ciz(); return; }
        if (e.target.closest("[data-perf-word]")) { perfWordIndir(); return; }
        const perfToplu = e.target.closest("[data-perf-toplu]");
        if (perfToplu) { perfTopluWordIndir(perfToplu.dataset.perfToplu); return; }
        const toplu = e.target.closest("[data-tanim-toplu]");
        if (toplu) { tanimTopluWordIndir(toplu.dataset.tanimToplu); return; }
        if (e.target.closest("[data-tanim-yazdir]")) { tanimYazdir(); return; }
        const satir = e.target.closest("tr[data-kisi]");
        if (satir && !e.target.closest("button")) detayAc(satir.dataset.kisi);
    });

    $("gorevAra").addEventListener("input", (e) => { durum.gorevAra = e.target.value; ciz(); });
    $("gorevGrupla").addEventListener("change", (e) => { durum.gorevGrupla = e.target.checked; ciz(); });
    document.querySelector("main").addEventListener("change", (e) => {
        if (e.target.matches("[data-sunum-logo]")) { sunumLogoSec(e.target).catch((h) => alert("Logo okunamadı: " + h.message)); return; }
        if (e.target.matches("[data-sunum-hazirlayan]")) { const a = sunumAyari(); a.hazirlayan = e.target.value.trim(); sunumAyarYaz(a); return; }
        if (e.target.matches("[data-tanim-sec]")) { durum.tanimSecim = e.target.value; ciz(); }
        if (e.target.matches("[data-deger-sec]")) { durum.degerSecim = e.target.value; ciz(); }
        if (e.target.matches("[data-perf-sec]")) { durum.perfSecim = e.target.value; ciz(); }
        if (e.target.matches("[data-yapi-tur]")) yapiAyarla(e.target.dataset.yapiTur, "tur", e.target.value);
        if (e.target.matches("[data-yapi-ust]")) yapiAyarla(e.target.dataset.yapiUst, "ust", e.target.value);
        const sozlukGirdi = e.target.closest("[data-sozluk-anahtar]");
        if (sozlukGirdi) {
            sozlukAyarla(durum.sozlukAlan, sozlukGirdi.dataset.sozlukAnahtar, sozlukGirdi.value);
            sozlukYaz();
            ciz();
        }
    });
    $("sozlukIndirBtn").addEventListener("click", () => jsonIndir(`ad-esleme-sozlugu-${bugun()}.json`, { surum: 1, ...sozluk }));
    $("sozlukInput").addEventListener("change", async (e) => {
        const dosya = e.target.files[0];
        e.target.value = "";
        if (!dosya) return;
        try {
            const veri = JSON.parse(await dosya.text());
            if (!veri || typeof veri !== "object" || Array.isArray(veri)) throw new Error("biçim");
            const yeni = {};
            SOZLUK_ALANLARI.forEach((a) => {
                if (veri[a.id] && typeof veri[a.id] === "object") {
                    yeni[a.id] = Object.fromEntries(Object.entries(veri[a.id]).filter(([, v]) => typeof v === "string" && v.trim()));
                }
            });
            if (veri._yoksay && typeof veri._yoksay === "object") yeni._yoksay = veri._yoksay;
            if (veri._yapi && typeof veri._yapi === "object") yeni._yapi = veri._yapi;
            if (veri._raporlama && typeof veri._raporlama === "object") yeni._raporlama = veri._raporlama;
            if (veri._pdfDisi && typeof veri._pdfDisi === "object") yeni._pdfDisi = veri._pdfDisi;
            const sayi = SOZLUK_ALANLARI.reduce((t, a) => t + Object.keys(yeni[a.id] || {}).length, 0);
            if (Object.keys(sozluk).length && !confirm(`Mevcut sözlük, dosyadaki ${sayi} eşlemeyle değiştirilsin mi?`)) return;
            sozluk = yeni;
            SOZLUK_ALANLARI.forEach((a) => { durum.filtre[a.id] = durum.filtre[a.id] !== undefined ? "" : undefined; });
            sozlukYaz();
            mesajGoster(`Sözlük yüklendi: ${sayi} eşleme.`);
            ciz();
        } catch (hata) {
            mesajGoster("Sözlük dosyası okunamadı (ad eşleme sözlüğü JSON'u bekleniyor).", true);
        }
    });
    $("sozlukSifirlaBtn").addEventListener("click", () => {
        const alan = durum.sozlukAlan;
        const n = Object.keys(sozluk[alan] || {}).length;
        if (!n && !sozluk._yoksay?.[alan]) return;
        if (!confirm(`${SOZLUK_ALANLARI.find((a) => a.id === alan).ad} için ${n} elle eşleme ve yoksayılan öneriler silinsin mi?`)) return;
        delete sozluk[alan];
        if (sozluk._yoksay) delete sozluk._yoksay[alan];
        if (durum.filtre[alan] !== undefined) durum.filtre[alan] = "";
        sozlukYaz();
        ciz();
    });
    $("grupAlan").addEventListener("change", () => ciz());

    $("gorevCsvBtn").addEventListener("click", () => {
        const { gruplar } = gorevHavuzuVerisi(filtreliKayitlar());
        csvIndir(`analiz-gorev-havuzu-${bugun()}.csv`, ["Görev", "Benzer yazım", "Kişi", "Aylık toplam (dk)", "Kişi içi pay (%)", "Sürekli", "Ara sıra", "Hesaplanamayan", "Yapanlar"],
            gruplar.map((g) => [g.metin, g.yazim, g.kisiler.length, Math.round(g.aylik), g.ortYuzde == null ? "" : g.ortYuzde.toFixed(1).replace(".", ","),
                g.surekli, g.araSira, g.hesapsiz, g.kisiler.map((k) => k.ad).join(", ")]));
    });
    $("karsilastirmaCsvBtn").addEventListener("click", () => {
        const veri = karsilastirmaVerisi(filtreliKayitlar(), $("grupAlan").value);
        csvIndir(`analiz-karsilastirma-${bugun()}.csv`, [$("grupAlan").selectedOptions[0].textContent, ...KARSILASTIRMA_SUTUNLARI.map((s) => s.ad)],
            veri.map((g) => [g.ad, ...KARSILASTIRMA_SUTUNLARI.map((s) => (s.metin ? s.metin(g) : s.deger(g)))]));
    });
    $("excelBtn").addEventListener("click", () => {
        const liste = filtreliKayitlar();
        if (!liste.length) return;
        xlsxIndir(`analiz-dokum-${bugun()}.xlsx`, excelSayfalari(liste));
    });
    document.querySelector("main").addEventListener("toggle", (e) => {
        if (e.target.matches?.(".admin-sunum-ayar")) durum.sunumAyarAcik = e.target.open;
    }, true);
    document.querySelector("main").addEventListener("keydown", (e) => {
        const satir = e.target.closest?.("tr[data-kisi]");
        if (satir && e.key === "Enter") detayAc(satir.dataset.kisi);
    });

    $("kisiCsvBtn").addEventListener("click", () => {
        const liste = siraliKisiler(filtreliKayitlar());
        csvIndir(`analiz-kisiler-${bugun()}.csv`, KISI_SUTUNLARI.map((s) => s.ad),
            liste.map((k) => KISI_SUTUNLARI.map((s) => (s.id === "form_tarihi" ? tarihFormatlaTR(alanDegeri(k, s.id)) : alanDegeri(k, s.id)))));
    });
    $("soruCsvBtn").addEventListener("click", () => {
        const soru = SORULAR.find((s) => s.id === durum.soruId);
        if (!soru) return;
        if (soru.tip === "matris") {
            const kaynak = SORULAR.find((s) => s.id === soru.satirKaynak);
            const liste = filtreliKayitlar();
            csvIndir(`analiz-${soru.id}-${bugun()}.csv`, ["Ortam", ...soru.secenekler.map((f) => f.etiket)],
                kaynak.secenekler.map((o) => [o.etiket, ...soru.secenekler.map((f) => liste.filter((k) =>
                    (k.cevaplar[soru.satirKaynak] || []).includes(o.deger) && (k.cevaplar[soru.id] || []).includes(`${o.deger}:${f.deger}`)).length)]));
            return;
        }
        const { basliklar, satirlar } = soruSatirlari(soru, filtreliKayitlar());
        csvIndir(`analiz-${soru.id}-${bugun()}.csv`, basliklar, satirlar.map((s) => s.hucreler));
    });

    $("detayKapatBtn").addEventListener("click", detayKapat);
    // PDF: görüşme panelindeki yazdırma görünümü (panel düzeltmeleri dahil); tarayıcıda "PDF olarak kaydet"
    $("detayPdfBtn").addEventListener("click", () => {
        const k = kayitlar.find((x) => x.id === durum.detayId);
        if (!k) return;
        if (pdfDisiMi(k)) { alert(`${k.ad} PDF dışı olarak işaretli; formu PDF olarak indirilmez.`); return; }
        kayitYazdir(pdfKayitlari([k]).kayitlar[0], { gorevDetay: true });
    });
    $("detayPdfDisiBtn").addEventListener("click", () => {
        const k = kayitlar.find((x) => x.id === durum.detayId);
        if (!k) return;
        pdfDisiDegistir(k);
        pdfDisiDugmesi(k);
        mesajGoster(pdfDisiMi(k) ? `${k.ad} PDF dışı: formu PDF olarak indirilmez, adı diğer PDF'lerde görünmez; analizlerde ve kişi sayısında kalır.` : `${k.ad} yeniden PDF'e alınıyor.`);
    });
    $("topluPdfBtn").addEventListener("click", () => {
        const { kayitlar: liste, disarida } = pdfKayitlari(siraliKisiler(filtreliKayitlar()));
        if (!liste.length) return;
        if (liste.length > 15 && !confirm(`${liste.length} kişinin formu tek PDF'e hazırlanacak (her kişi ayrı sayfada başlar)${disarida.length ? `; PDF dışı: ${disarida.map((k) => k.ad).join(", ")}` : ""}. Devam edilsin mi?`)) return;
        kayitlariYazdir(liste, `is-analizi-formlari-${liste.length}-kisi-${bugun()}`, { gorevDetay: true });
    });
    $("kisiPdfZipBtn").addEventListener("click", () => kisiPdfZipIndir().catch((e) => { console.error(e); alert("PDF'ler hazırlanamadı: " + e.message); }));
    $("detayDuzenleBtn").addEventListener("click", () => duzenModu(true));
    $("detayVazgecBtn").addEventListener("click", () => duzenModu(false));
    $("detayKaydetBtn").addEventListener("click", () => duzeltmeyiKaydet().catch((e) => alert("Kaydedilemedi: " + e.message)));
    $("detayJsonBtn").addEventListener("click", () => {
        const k = kayitlar.find((x) => x.id === durum.detayId);
        if (k) jsonIndir(`${dosyaAdiParcasi(k.ad)}-${k.duzeltmeler?.length ? "duzeltilmis-" : ""}${bugun()}.json`, disaAktarim(k));
    });
    $("yedekBtn").addEventListener("click", () => {
        if (!kayitlar.length) return;
        const liste = [...kayitlar].sort((a, b) => karsilastir(a.ad, b.ad)).map(yedekKaydi);
        jsonIndir(`analiz-paneli-yedek-${liste.length}-kisi-${bugun()}.json`, liste);
        const duzeltilen = kayitlar.filter((k) => k.duzeltmeler?.length).length;
        mesajGoster(`${liste.length} kişi tek JSON dosyasına indirildi${duzeltilen ? ` (${duzeltilen} kişinin panel düzeltmeleri dahil)` : ""}. Filtreler uygulanmadı; dosya analiz paneline ya da görüşme paneline yüklenebilir.`);
    });
    $("duzeltilenBtn").addEventListener("click", () => {
        const liste = kayitlar.filter((k) => k.duzeltmeler?.length);
        if (liste.length) jsonIndir(`duzeltilmis-kayitlar-${bugun()}.json`, liste.map(disaAktarim));
    });
    $("detayIcerik").addEventListener("click", (e) => {
        if (e.target.closest("[data-geri-al]")) { duzeltmeleriGeriAl(); return; }
        const sil = e.target.closest("[data-satir-sil]");
        if (sil) { sil.closest("tr").remove(); return; }
        const ekle = e.target.closest("[data-satir-ekle]");
        if (ekle) {
            const soru = SORULAR.find((s) => s.id === ekle.dataset.satirEkle);
            const tbody = $("detayIcerik").querySelector(`[data-alan="${soru.id}"] tbody`);
            tbody.insertAdjacentHTML("beforeend", tabloSatiri(soru, {}, "yeni"));
            tbody.lastElementChild.querySelector("textarea, select, input")?.focus();
        }
    });
    $("detayModal").addEventListener("click", (e) => { if (e.target === $("detayModal")) detayKapat(); });
    document.addEventListener("keydown", (e) => { if (e.key === "Escape" && durum.detayId) detayKapat(); });
    $("detayWordBtn").addEventListener("click", async () => {
        const k = kayitlar.find((x) => x.id === durum.detayId);
        if (!k) return;
        try {
            await isAnaliziWordAktar({ form_tarihi: k.form_tarihi, cevaplar: k.cevaplar });
        } catch (e) {
            alert("Word oluşturulamadı: " + e.message);
        }
    });
    $("detayKaldirBtn").addEventListener("click", async () => {
        const id = durum.detayId;
        const k = kayitlar.find((x) => x.id === id);
        if (!k || !confirm(`${k.ad} panelden kaldırılsın mı? (JSON dosyasına dokunulmaz)`)) return;
        kayitlar = kayitlar.filter((x) => x.id !== id);
        if (dbKullanilabilir) { try { await dbSil(id); } catch (e) { /* bellekten silindi */ } }
        detayKapat();
        ciz();
    });

    // ---- açılış ----
    (async () => {
        try {
            kayitlar = ((await dbHepsi()) || []).map(turet);
        } catch (e) {
            dbKullanilabilir = false;
            mesajGoster("Tarayıcı deposu kullanılamıyor; yüklenen veriler sayfa kapanınca silinir.", true);
        }
        ciz();
    })();
})();
