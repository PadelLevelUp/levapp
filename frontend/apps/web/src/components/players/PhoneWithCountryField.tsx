/**
 * messaging.whatsapp-handoff rule 5 / criterion 13 (PAD-972): a student's phone with a list of country codes
 * beside the number. The value is the split of `@levelup/config` (`splitStoredPhone` / `joinPhoneField`):
 * a listed code is chosen and the rest is in the box; an unlisted code leaves no code chosen and the whole
 * number in the box, so saving it unchanged keeps it as it was.
 */
import { useTranslation } from "react-i18next";
import {
  PHONE_COUNTRY_CODES,
  PHONE_COUNTRY_ISO,
  countryName,
  type PhoneCountryCode,
  type PhoneFieldValue,
} from "@levelup/config";
import { Input } from "@/components/ui/input";

const NO_CODE = "";

interface Props {
  value: PhoneFieldValue;
  onChange: (next: PhoneFieldValue) => void;
  disabled?: boolean;
  /** Test-id prefix: `<id>-code` and `<id>-number`. */
  testId?: string;
  /** The number box's own test id, where an older one must stay (`player-info-phone-input`). */
  numberTestId?: string;
  placeholder?: string;
  className?: string;
  inputClassName?: string;
}

export function PhoneWithCountryField({
  value, onChange, disabled, testId = "phone-field", numberTestId, placeholder, className, inputClassName,
}: Props) {
  const { t, i18n } = useTranslation();
  return (
    <div className={`flex gap-2 min-w-0 ${className ?? ""}`}>
      <select
        aria-label={t("messages.whatsapp.countryCode")}
        data-testid={`${testId}-code`}
        className={`shrink-0 max-w-[45%] rounded-md border border-input bg-background px-2 text-sm ${inputClassName ?? "h-10"}`}
        value={value.code ?? NO_CODE}
        disabled={disabled}
        onChange={(e) =>
          onChange({ ...value, code: e.target.value === NO_CODE ? null : (e.target.value as PhoneCountryCode) })
        }
      >
        {value.code === null && <option value={NO_CODE}>{t("messages.whatsapp.noCode")}</option>}
        {PHONE_COUNTRY_CODES.map((code) => (
          <option key={code} value={code}>
            {countryName(PHONE_COUNTRY_ISO[code], i18n.language)} +{code}
          </option>
        ))}
      </select>
      <Input
        aria-label={t("messages.whatsapp.number")}
        data-testid={numberTestId ?? `${testId}-number`}
        placeholder={placeholder}
        type="tel"
        inputMode="tel"
        autoComplete="tel-national"
        value={value.number}
        disabled={disabled}
        onChange={(e) => onChange({ ...value, number: e.target.value })}
        className={`flex-1 min-w-0 ${inputClassName ?? ""}`}
      />
    </div>
  );
}
