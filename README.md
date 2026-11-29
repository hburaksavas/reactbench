# ReactBench

ReactBench, VS Code'da JavaScript ve JSX bileşenlerini bulur, tamamlar ve import eder. Bir JavaScript veya JSX dosyası açtığınızda çalışma klasörünü tarar. Dosyalar eklendiğinde, değiştiğinde veya yeniden adlandırıldığında arama sonuçlarını günceller.

## Kurulum

1. [GitHub Releases](https://github.com/hburaksavas/reactbench/releases/latest) sayfasından güncel VSIX dosyasını indirin.
2. VS Code 1.85 veya daha yeni bir sürümde Komut Paleti'ni açıp **Extensions: Install from VSIX…** komutuyla dosyayı seçin.
3. Bir yerel proje klasörü ve bir `.js` veya `.jsx` dosyası açın.

## Kullanım

- **ReactBench: Component Ara** komutunda bileşen adının başını yazıp tanım dosyasını açın.
- **ReactBench: Component Import Ekle** komutuyla seçtiğiniz bileşeni açık JavaScript veya JSX dosyasına aktarın.
- JSX içinde `<Credit` yazıp bir öneri seçin. ReactBench etiketi tamamlar ve gereken import'u ekler. Var olan prop'ları korur ve eşleşen kapanış etiketini günceller.
- **ReactBench: Proje Ayarlarını Göster** komutuyla çalışma alanındaki Webpack, Babel ve `jsconfig.json` yapılandırmalarını açın.
- **Format Document** komutunda ReactBench'i seçerek proje Prettier ayarlarıyla biçimlendirin.

ReactBench büyük harfle başlayan adlandırılmış fonksiyonları, JSX içeren değişken export'larını ve React'in `memo` ve `forwardRef` sarmalayıcılarını tanır. JSX içeren default export'larda bileşen adını bildirimden, anonim bileşenlerde dosya adından alır. Anonim bir `index.js` veya `index.jsx` için klasör adı kullanılır.

### Alias ayarı

Arama ve JSX tamamlama, ayrı satırda dışa aktarılan bileşenleri de bulur (`export { Button as PrimaryButton }`). Bir `index.js` dosyasında `export { default as Button } from './Button'` varsa sonuç listesindeki yol üzerinden bu giriş noktasını seçebilirsiniz. **Component Ara** bileşenin tanımını açar. **Component Import Ekle** ve JSX tamamlama seçtiğiniz giriş noktasından import eder.

ReactBench aynı modülden yapılan importları birleştirir ve mevcut yerel adı tekrar kullanır. İsim çakışırsa klasör adından yeni bir ad üretir. Örneğin, `admin/Button.jsx` için `AdminButton` kullanabilir. JSX tamamlaması açılış ve kapanış etiketlerini bu adla yazar.

ReactBench, düzenlediğiniz dosyaya en yakın çalışma alanı `jsconfig.json` dosyasındaki `compilerOptions.paths` eşlemelerini ve `baseUrl` değerini okur. Örneğin `"paths": { "@ui/*": ["src/components/*"] }` tanımlıysa ek ayar gerekmez. Elle belirttiğiniz eşlemelere öncelik vermek için `.vscode/settings.json` kullanabilirsiniz.

```json
{
  "reactbench.aliases": {
    "@ui": "src/components"
  }
}
```

Bu ayarla `src/components/CreditForm.jsx` dosyasından eklenen import yolu `@ui/CreditForm.jsx` olur. Alias eşleşmesi yoksa göreli yol kullanılır.

## Geliştirme

Node.js 22 veya daha yeni bir sürümle aşağıdaki komutları çalıştırın.

```sh
npm ci
npm test
npm run test:vscode
npm run package
```

VS Code farklı bir konuma kuruluysa `VSCODE_EXECUTABLE` değerini çalıştırılabilir dosyanın yoluna ayarlayın. `npm run package`, çalışma dizininde bir VSIX üretir. Dosya adını belirlemek için `npm run package -- --out reactbench.vsix` kullanın.

### JSX ile çalışma

- **ReactBench · Bileşenin Kullanımlarını Bul** komutunu bir bileşen bildirimi, import edilen ad veya açılış etiketi üzerinde çalıştırın. Sonuçlar alias ve yeniden export üzerinden gelen JSX kullanımlarını da içerir.
- Bir JSX etiketi kapsamda tanımlı değilse `Ctrl+.` ile import adaylarını açın. Adayların modül yolları listelenir.
- `export * from './forms'` üzerinden gelen adlandırılmış bileşenler ortak giriş noktasından import edilebilir. Aynı ad farklı tanımlardan geliyorsa ortak giriş noktası o adı sunmaz.
- `function Card({ title, compact = false })` gibi bir bileşende JSX düzenlerken henüz yazılmamış prop adları önerilir.
- Açık JS/JSX belgelerindeki düzenlemeler dizine yansır. Kaydetmeden kapattığınızda diskteki sürüm yeniden kullanılır.
- **ReactBench · Seçili JSX’i Bileşene Çıkar** komutu tek bir öğe veya fragment için aynı klasörde yeni bir `.jsx` dosyası oluşturur ve dış kapsamdaki bağları prop olarak geçirir. `this`, `super`, atama ve artırma gibi kapsama bağlı ifadeler içeren seçimler için mevcut kod korunur.
- Import adaylarında belirli modül yollarını öne almak için `"reactbench.preferredEntrypoints": ["@ui", "@forms"]` ayarını kullanın. Sıralama import komutunda, JSX tamamlamada ve hızlı düzeltmede uygulanır.
