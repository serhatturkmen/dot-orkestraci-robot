/**
 * "Yazmaya başlayınca odaklan" davranışının yazı alanı kayıtları.
 *
 * Uygulamada hiçbir yazı alanı odaklı değilken kullanıcı bir karaktere
 * bastığında, o an görünür olan en güncel alana odaklanılır. Kayıt sırası
 * önemlidir: sonradan açılan pencereler (sohbet, terminal) alttaki hızlı
 * kutunun önüne geçer; pencere kapanınca kaydı silinir ve sıra tekrar
 * alttaki alana döner.
 */

type TextInput = HTMLInputElement | HTMLTextAreaElement;
type InputGetter = () => TextInput | null;

const inputs: InputGetter[] = [];

/** Bir yazı alanını kaydeder; dönen fonksiyon kaydı siler. */
export function registerTextInput(get: InputGetter): () => void {
  inputs.push(get);
  return () => {
    const index = inputs.indexOf(get);
    if (index >= 0) inputs.splice(index, 1);
  };
}

/**
 * Görünür kayıtlı alanların en sonuncusuna odaklanır ve imleci metnin
 * sonuna alır. Hiçbir alan görünür değilse `false` döner.
 */
export function focusActiveTextInput(): boolean {
  for (let index = inputs.length - 1; index >= 0; index -= 1) {
    const el = inputs[index]();
    if (!el || !isVisible(el)) continue;
    el.focus();
    const end = el.value.length;
    try {
      el.setSelectionRange(end, end);
    } catch {
      // Bazı input türleri seçim aralığını desteklemez; odak yeterli.
    }
    return true;
  }
  return false;
}

/** Etkinlik hedefi zaten yazı girilebilen bir öğe mi? */
export function isTypingTarget(target: EventTarget | null): boolean {
  if (!(target instanceof HTMLElement)) return false;
  if (target.isContentEditable) return true;
  return (
    target.tagName === "INPUT" ||
    target.tagName === "TEXTAREA" ||
    target.tagName === "SELECT" ||
    target.closest("[contenteditable='true']") !== null
  );
}

/** Öğe gerçekten çiziliyor mu? `display: none` / sökülmüş alanları eler. */
function isVisible(el: HTMLElement): boolean {
  return el.isConnected && el.getClientRects().length > 0;
}
