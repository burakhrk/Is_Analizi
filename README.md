# İş Analizi Odaklı Uygulama

IsAnaliziForm'un birebir dijital karşılığı: web formu + resmi Word şablonuna
birebir formatlı `.docx` çıktı.

Odak:

- İş analizi formu oluşturma (formdaki 12 bölümün tamamı)
- Kayıtları listeleme (taslak / tamamlandı)
- Soruları merkezi dosyadan yönetme (`js/questions.js`)
- Resmi şablona doldurulmuş `.docx` aktarma (Word butonu)
- JSON ile içe/dışa aktarma
- Verileri tarayıcıda `localStorage` ile saklama

## Word şablonu

- `IsAnaliziForm.doc`: Word'den gelen orijinal form (değiştirilmez referans).
- `assets/IsAnaliziForm-template.docx`: doldurulabilir şablon. `{{alan_adi}}`
  yer tutucuları içerir; uygulama bu dosyayı kayıt verisiyle doldurup `.docx`
  indirir. Biçim (tablolar, başlıklar, sayfa yapısı) orijinal formla aynıdır.
- Alan kimlikleri `js/questions.js` içindeki soru `id` alanlarıyla birebir
  eşleşir (`js/word-export.js` içindeki `wordVerisiniHazirla` bu eşlemeyi kurar).
- Tekrarlı tablolar (görevler, belgeler, kontaklar…) şablonda döngü satırıdır:
  web formunda istenildiği kadar satır eklenir, Word çıktısında tablo aynı
  sayıda satırla oluşur. Boş tablo tek boş satırla çıkar. Sabit tablolar
  (genel bilgiler, çaba, risk, matris, imza) formdaki gibidir.
- Tek sütunlu cevap kutularında (2.2, 4.1, 6.1, 7.1…) cevabın her satırı
  kutunun kendi çizgisine yazılır; kutu orijinal boyunda kalır, taşan
  cevapta büyür.
- Bazı işaretler koddan gelir: 8.3/9.1 Evet-Hayır, 9.3 sayıları ve form tarihi
  cevapsızsa orijinal `___` çizgisi kalır; 9.3 toplamı doğrudan + dolaylıdır;
  4.6.1 matrisi `ortam_faktor` listesinden (`ortam:faktor`) dolar.
- 2.1'de dakika girilir; yüzde aylık süreden hesaplanır (dakika × adet × ayda kaç
  kez, ay 4 hafta, haftada 5 gün 20 / 6 gün 24 gün). Sıklık metinden okunur
  ("2 haftada 1", "3 ayda"); okunamazsa görev hesap dışı kalır, hata verilmez.
- Şablon güncellenirse (ör. form değişirse): yeni `.doc` dosyasını Word ile
  `.docx` olarak `assets/IsAnaliziForm-template.docx` üzerine kaydedin ve
  yer tutucuları koruyun. Tablolar satır içi kalmalı
  (Tablo Özellikleri'nde "Metin Kaydırma: Yok"); kayan tablo sayfa bölemez.

## Analiz paneli

`admin.html`: görüşme panelinden ayrı, yerelden toplu JSON yükleyip inceleme
sayfası (görüşmeler ana sayfasındaki **Analiz Paneli** düğmesiyle açılır). JSON dosyaları, klasör ya da
sürükle-bırak ile eklenir (bırakılan klasörlerin alt klasörleri dahil tüm JSON'ları
alınır); aynı kayıt tekrar gelirse en güncel hali kalır.
Sekmeler: Kişiler (filtre, aramada eşleşen cümle, sıralama, detay, Word),
Soru Bazlı (cevap dağılımı, çubuğa tıklayıp süzme), Görev Havuzu (benzer
görevler birleşik, aylık iş yükü), Karşılaştırma (departman / bölüm / ünvan /
görüşmeci / vardiya bazında), Raporlama Ağacı (üst amir cevaplarından; organizasyon şeması
görünümü: amir üstte, bağlıları altında yan yana, ekibi olmayan çok sayıda bağlı tek
sütunda; kısaltılmış, yazım hatalı ya da birden çok ad yazılmış amirler kayıtlı kişiyle
eşleştirilir; "Liste" ile girintili görünüme geçilir; **Raporlama düzeltmeleri** ile formu
değiştirmeden kişinin ya da görüşülmemiş bir amirin amiri değiştirilir, birden çok
(ortak / dönüşümlü) amir tanımlanır, kişi en üste alınır ya da bir amir adı kayıtlı kişiyle
eşlenir; düzeltmeler Ad Eşleme sözlüğüyle saklanır ve yedeklenir), Süreç
(birimler arası belge akışı, iş tekrarı, onay zinciri), Risk (yedeklilik, hata
ve kontrol boşluğu, yetki uyumu; **görev çakışması ve sorumluluk**: irsaliye, etiket,
tır yükleme, sayım, KKD dağıtımı gibi destek işlerinden en az iki ünvan ve iki bölüm / alt
bölümde yürütülenler, işi "tanımım dışında" görenler ve çalışanların önerdiği sahip; sahibi
belirtilmemiş ya da kontrol edeni olmayan işler; iş tanımı dışında yapılan işler (10),
yapılmaması gereken işler (5.1) ve amiri dışında en az 3 kişiden talimat alanlar; aynı
bulgular yönetim raporunda ve sunumda ayrı bölüm olarak yer alır), Verimlilik (otomasyon potansiyeli, görev
profili, sistem matrisi), Görev Tanımı (kişi ya da ünvan bazında taslak; Word
.doc ve yazdır, ayrıca yetkinlik ve eğitim ihtiyacı) ve Veri Kalitesi (boş
sorular, hesaplanamayan görevler, eksik bilgiler). Görev sınıflandırması ve
otomasyon adayları görev metnindeki anahtar kelimelere dayanır. Kişi detayındaki
**Düzenle** ile hatalı cevaplar panelde düzeltilir: özgün cevaplar saklanır, her
değişiklik (tablolarda satır bazında) listelenir ve tümü geri alınabilir;
düzeltilmiş kayıt görüşme paneline yüklenebilen JSON olarak indirilir. Özgün
JSON dosyası değişmez; aynı dosya tekrar yüklenirse düzeltmenin üstüne yazılmaz.
Kişiler tablosunda ismin yanındaki ✎ formu doğrudan düzenleme modunda açar.
**Tabloda düzenle** ile ad, ünvan, bölüm, departman, görüşmeci, vardiya, haftalık gün
ve kayıt durumu (taslak / tamamlandı) hücrede değiştirilebilir; satırlar seçilip bir
alana toplu değer verilebilir. Değişiklikler "Kaydet" ile aynı düzeltme sistemine
yazılır ve geri alınabilir.
**Veri Tamamlama** sekmesi analizleri zayıflatan eksik ya da okunamayan cevapları
(ünvan, bölüm / departman tutarlılığı, haftalık gün, görevlerin süre ve sıklığı,
işe alım bilgileri, riskler, vekâlet, performans, memnuniyet…) öncelik, etkilediği
analiz ve görüşmeciye sorulacak soruyla listeler; görüşmeci bazında takip listesi
Word olarak indirilir. Panelde yapılan her düzeltme analizlere ve yönetim raporuna
hemen yansır.
**Organizasyon** sekmesinde her birimin departman (ana birim, ör. Üretim) mı bölüm
(alt birim, ör. Donuk) mı olduğu ve bölümlerin bağlı olduğu departman tanımlanır;
panel cevaplardan bir öneri çıkarır, tanım Ad Eşleme sözlüğüyle saklanır. "Kayıt
kontrolü" yer değiştirmiş, yanlış departmana bağlanmış ya da bölüm yerine üst birim
yazılmış kayıtları bulur; önerilen değerler düzenlenip tek tek ya da (yapı
onaylandıktan sonra) toplu uygulanır. Düzeltmeler panel düzeltmesi olarak kaydedilir,
geri alınabilir ve düzeltilmiş JSON'a yansır.
**Ad Eşleme** sekmesinde departman, bölüm, ünvan, vardiya ve görüşmecinin farklı
yazımları tek standart ada bağlanır (benzer yazımlar öneri olarak gelir); filtreler,
karşılaştırma ve analizler standart adı kullanır. Sözlük tarayıcıda saklanır, JSON
olarak indirilip başka bilgisayara yüklenebilir; cevaplar ve Word çıktısı değişmez.
**Zaman Dağılımı** sekmesi görev sürelerini kapasite doluluğu olarak yorumlamaz:
aynı anda yürüyen işler ayrı yazıldığından beyan toplamları 180 saati aşabilir. Esas
alınan, her görevin kişinin zamanındaki payıdır (görev süresi / kişinin tüm
görevlerinin süresi; kişi başı toplam %100). Kişi bazında en çok zaman alan görevler
ve payları, birim bazında zamanın iş türlerine dağılımı (satır toplamı %100)
gösterilir. Panel, Word'ün okuyamadığı süreleri ("2 saat", "30-45") okur, adet
sütunundaki sıklığı kullanır ve tek başına günlük mesaiyi aşan görevde süreyi toplam
sayar; her düzeltme not olarak listelenir. Saat gereken analizlerde (görev havuzu,
otomasyon adayları) süre görev payı × kişi başı 180 saattir. Word'deki yüzde hesabı
değişmez.
**Görev Tanımı > İşe alım kriterleri** eğitim düzeyi ve alanı, deneyim süresi ve
sektörü, sertifika ve yetkinlik cevaplarını standart kalemlere çevirir (yetkinlik
sözlüğü: "etkili iletişim", "güçlü iletişim" → İletişim) ve ünvan ya da kademe
(ünvandan çıkarılan: Personel, Formen, Mühendis, Sorumlu/Uzman, Şef, Amir…)
bazında kaç görüşmenin hangi kriteri istediğini gösterir: yarısı ve üstü
"Zorunlu (öneri)" / "Temel", daha azı "Tercih"; veri eksikleri ve görüş ayrılıkları
işaretlenir. Görev tanımı belgesi bu kriterleri ve çalışma koşullarını içerir;
kademe bazında da üretilir ve tüm ünvanlar / kademeler tek Word dosyasına indirilebilir.
Belge, KILIÇ standart iş tanımı (F-04) yapısını izler: kişi adı içermez, en çok 12 görev
ve toplamı %100 zaman payı, temel çıktılar, başarı ölçütleri, yetki sınırları,
iç / dış arayüzler, gerekli nitelikler, çalışma koşulları, mevzuat temas noktaları,
otomatik iş tanımı kontrol listesi (El Kitabı 5.1) ve imza alanları.
**Değerleme Hazırlığı** sekmesi her ünvan için 15 değerleme faktörünün (F01–F15)
görüşmeden çıkan sinyalini, kanıt sınıfını (görüşme = D, beyan) ve komitenin
arayacağı kanıtı gösterir; eski formun faktör eşlemesi İş Analizi Uygulayıcı El
Kitabı 1.1'den alınır. Seviye önermez. Ünvan bazında ya da toplu Word (komite kopyası,
kişi adı yok) indirilebilir. **Aynı iş testi** (F-02 13.3) aynı ünvandaki her kişi çiftini
ve aynı kademe / departmandaki farklı ünvanları amaç (görev içeriği), çıktı / KPI, yetki,
koşullar ve nitelikler üzerinden karşılaştırır: 5/5 aynı iş, 3–4 varyant, ≤2 ayrı iş;
"?" veri eksiğidir. Otomatik ön testtir, kararı analist verir.
**Veri Tamamlama > Teslim kontrolü** İş Analizi Uygulayıcı El Kitabı 10.13'teki 14
otomatik kontrolden eski forma uyan 10'unu (mükerrer kayıt, görev süreleri, en az 3 görev,
amaç, performans göstergesi, çalışma yeri %100, yetkiler, mevzuat, ortam ve risk, rol
sahibi beyanı) kişi bazında uygular ve her kaydı TAMAM / İNCELE olarak işaretler. **İşin Analizi > Özet** bu bölümün değerlemeye girmediğini
belirtir, 3 kişiden küçük bölümlerin oranlarını gizler ve personel ihtiyacını işin
fiziksel gereği (palet, buz, taşıma) üzerinden sayar.
**Eğitim** sekmesi eğitim ihtiyaçlarını çıkarır: riske özel İSG (ortam koşulu, ekipman),
kalite sistemleri, olası hatalardan mesleki konular (kurum dışına yansıyan,
giderilemeyen ya da yalnızca kişinin fark ettiği hatalar yüksek öncelik), uyum süresi,
liderlik, çapraz eğitim (vekâlet edeni olmayanlar), sistem ve koordinasyon. Eğitim
planı, kişi bazında liste, bölüm × tür tablosu ve iç eğitmen adayları üretir. Form
kişinin sahip olduğu belge ve eğitimleri sormadığından bunlar öneridir; kişisel
eğitim kayıtlarıyla karşılaştırılmalıdır. Temel İSG ve hijyen / sanitasyon eğitimi işe
girişte tüm çalışanlara verildiği için listelere alınmaz (raporlarda tek satırla belirtilir);
hijyen belgesi işe alım kriterlerinde ön şart değil, "işe girişte verilir" olarak görünür.
**Performans** sekmesi ünvan, kademe ya da kişi için performans standardı taslağı
önerir: verimlilik (zaman payı en yüksek görevler), kalite (olası hatalar), zamanlılık
(gönderilen belgeler), uyum (yapılan kontroller), yönetim (bağlı personel) ve güvenlik;
kişinin yazdığı göstergeler ayrıca listelenir. "Gerçekleşen" sütunu boş bir
değerlendirme formu olarak Word'e (tek ya da tüm ünvan / kademeler) indirilir.
"Ölçüm durumu" bölüm bazında performansın ölçülüp ölçülmediğini gösterir.
**İşin Analizi (5)** sekmesi 5. bölümü özetler: bölüm bazında memnuniyet, personel
sıkıntısı, eleman yeterliliği, devamsızlık, istenen ek kişi ve organizasyon değişikliği
talebi; başka kadroya devredilmesi istenen işler (5.1, 5.4); yapılamayan işler, yeni
hizmet önerileri ve koordinasyon sorunları (5.2, 5.3, 5.5); öneri ve engellerin
(5.10–5.12) 13 temaya dağılımı; organizasyon önerileri (5.13).
**Yönetim Raporu** sekmesi tüm analizleri tek bir belgede özetler (yalnız direktöre sunulur;
kişi adları maskelenmez, küçük bölümler de gösterilir)
(16 bölüm, içindekiler ve çubuk grafiklerle): yönetici özeti, öncelik ve önerilen
sorumluyla aksiyon listesi, öncelikli bölümler (öncelik puanı 0–100; tüm bölümler), organizasyon yapısı ve kadro, bölüm × vardiya dağılımı ve vardiya karşılaştırması
(vardiyalar görüşmede söylendiği gibi, çoğunlukla amir adıyla), zaman dağılımı ve görev profili (görev süreleri kapasite
doluluğu olarak değil, her görevin kişinin zamanındaki payı olarak yorumlanır; kişi
başı toplam %100), görev çakışması ve sorumluluk, süreç ve
belge akışları, yedeklilik / hata / yetki riskleri, kademe bazında işe alım kriterleri,
eğitim, performans, çalışma koşulları, çalışma iklimi (toplu sayılar), sosyal sorunlar (4.6.2: konu, bölüm, adı geçen kişiler ve beyanlar),
memnuniyet, öneri temaları ve iyileştirme engelleri (ayrı ayrı), bölüm profilleri ve yöntem / sınırlılıklar. Filtrelere uyar
(bölüm raporu alınabilir); Word (.doc) ya da yazdır / PDF olarak indirilir.
Bölüm sayıları ve bölüm tabloları Organizasyon sekmesindeki yapıya göre hesaplanır:
ana bölüm (Üretim, Kalite…) ve alt bölüm (Fileto, Donuk…; tabloda "↳"); formda alanlar
ters ya da eksik yazılmışsa da kişi doğru yere düşer, alt bölümü olmayan kişiler (şef,
vardiya amiri gibi bölüm düzeyindeki roller) ana bölüm satırında sayılır. Sunum sayı odaklıdır: yüzde yerine "31 / 48" gösterilir.
**PowerPoint indir** aynı veriden 16:9 bir sunum (.pptx, ~24 slayt) üretir: logolu
kapak, içindekiler, "bir bakışta" göstergeleri, yönetici özeti, öncelik renkli
aksiyonlar, öncelikli bölümler, kadro, kapasite, işe alım, eğitim, performans, çalışma
koşulları, iklim (yalnızca toplu sayılar), memnuniyet, öneri temaları, yöntem ve
kapanış. Her slaytta Kılıç Holding ve Agromey logoları ile "Hazırlayan" bilgisi yer
alır. **Sunum ayarları** kutusundan hazırlayan adı değiştirilebilir ve logolar (PNG /
JPG) yüklenebilir; Kılıç logosu `assets/logo-kilic.jpg` dosyasından varsayılan gelir,
yüklenmeyen logo yerine kurum adı yazılır. Grafikler PowerPoint şekilleridir, metinler
düzenlenebilir; dosya tarayıcıda, dış kütüphane indirilmeden oluşturulur ve çalışan adı
içermez.
**Çalışma Koşulları** sekmesi olumsuz çalışma koşullarını gösterir: bölüm risk kartı
(en yüksek iş kazası riski, başlıca ortam koşulları, fiziksel efor, fazla mesai ve nöbet,
memnuniyet), şiddet × sıklık risk matrisi ve yüksek riskli çalışanlar,
ortam × faktör ve bölüm × faktör tabloları, kişi bazında fazla mesai (aylık saate
çevrilir) ve nöbet (aylık güne çevrilir) uyarıları, açık uçlu cevaplardan çıkarılan
önceliklendirilmiş iyileştirme listesi.
**Çalışma İklimi** sekmesi 4.6.2 sosyal sorunlar ile 4.9, 5.3, 5.4, 5.9, 5.12 ve en
zor yanlar cevaplarındaki psikolojik taciz (mobbing), aşağılama, ayrımcılık, çatışma,
rol belirsizliği ve iş yükü adaletsizliği işaretlerini şiddet düzeyiyle gösterir; adı
geçen kişilerin kaç farklı görüşmede anıldığını sayar. İsimler açık gösterilir;
gerekirse "İsimleri gizle" ile gizlenir (metin ve CSV dahil). İşaretler doğrulanmamış beyandır; İK / etik kurul
süreciyle ele alınmalıdır.
Her görünüm
CSV'ye, filtrelenen kişilerin tüm cevapları Excel'e (.xlsx, tablolar ayrı
sayfada) aktarılır. Paneldeki PDF'lerde görev satırlarının açılır detayları (gelen / giden belge, girdi, sistem, çıktı,
kontrol) görev tablosunun altında görev bazında da yazılır; görüşme formunun kendi çıktısı değişmez. **Toplu PDF** filtrelenen formları tarayıcının yazdırma penceresiyle
tek PDF'te verir; kişi detayındaki **PDF'e alma** ile işaretlenen kişinin formu hiçbir PDF'e girmez,
adı diğer formların PDF'lerinde görünmez (analizlerde ve kişi sayısında kalır; işaret sözlükle yedeklenir); **Kişi başı PDF (zip)** her kişinin formunu ayrı bir PDF dosyası olarak
tek zip'e koyar (A4, sayfa sonları soru ve tablo satırı aralarında, sayfa numaralı;
html2canvas + jsPDF ile tarayıcıda üretilir, görüntü tabanlıdır, 48 kişi ≈ 20 sn / 70 MB).
**Toplu JSON indir** paneldeki tüm kişileri (filtreler
uygulanmadan) tek dosyaya yedekler; dosya görüşme paneline de yüklenebilir, analiz
paneline geri yüklenince panel düzeltmeleri de geri gelir. Veriler tarayıcının IndexedDB'sinde ayrı bir depoda
(`is_analizi_analiz`) tutulur; görüşme kayıtlarına yazılmaz.

## Form dönüştürücü (ayrı sayfa)

`donusturucu.html` analiz panelinden bağımsız, tek işi olan bir sayfadır: görüşme JSON'ları
(tek kişilik formlar, çok kişilik yedekler ya da klasör) toplu yüklenir, her kişinin formu
ayrı **PDF** ya da **Word** (.docx, resmi şablonla) olarak indirilir; "Tümü" düğmeleri
hepsini kişi başı ayrı dosya olarak tek zip'te verir. PDF, formun tüm sorularını ve görev
satırlarının detaylarını içerir. Veriler yalnız tarayıcıda işlenir, saklanmaz.

Başka bir bilgisayarda kullanmak için tek dosyalık sürüm üretilir:

    python araclar/tek_dosya.py

Çıktı `dist/is-analizi-donusturucu.html` tüm betikleri ve Word şablonunu içinde taşır;
kopyalanıp çift tıklanarak internetsiz açılır (Chrome / Edge). Kaynak dosyalar
(`questions.js`, `word-export.js`, `print.js`…) değişince komut yeniden çalıştırılmalıdır.

## Çalıştırma

Statik dosyalar yeterlidir, örn. proje klasöründe:

```sh
python -m http.server 8001
```

Ardından `http://localhost:8001/` adresini açın.
