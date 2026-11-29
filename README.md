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

Projenizdeki modül çözümleyicinin kullandığı alias'ları `.vscode/settings.json` içinde eşleyin.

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
