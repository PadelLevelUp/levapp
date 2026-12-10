/**
 * messaging.whatsapp-handoff rule 5 / criterion 13 (PAD-972) on iOS: a student's phone with a list of country
 * codes beside the number; the twin of web's `PhoneWithCountryField`. The value is `@levelup/config`'s split
 * (`splitStoredPhone` / `joinPhoneField`): a listed code is chosen and the rest is in the box; an unlisted
 * code leaves no code chosen and the whole number in the box.
 */
import * as React from "react";
import { View } from "react-native";
import { useTranslation } from "react-i18next";
import {
  PHONE_COUNTRY_CODES,
  PHONE_COUNTRY_ISO,
  countryName,
  type PhoneCountryCode,
  type PhoneFieldValue,
} from "@levelup/config";
import { Input } from "@/components/ui/input";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue, type Option } from "@/components/ui/select";

interface Props {
  value: PhoneFieldValue;
  onChange: (next: PhoneFieldValue) => void;
  disabled?: boolean;
  /** Test-id prefix: `<id>-code`, `<id>-code-option-<code>` and `<id>-number`. */
  testID?: string;
  /** The number box's own test id, where an older one must stay (`player-info-phone-input`). */
  numberTestID?: string;
  numberAccessibilityLabel?: string;
  /** Inside a dialog: its `innerPortalHost`, so the list opens above the panel, not behind it (B-295). */
  portalHost?: string;
}

export function PhoneWithCountryField({
  value, onChange, disabled, testID = "phone-field", numberTestID, numberAccessibilityLabel, portalHost,
}: Props) {
  const { t, i18n } = useTranslation();
  const label = (code: PhoneCountryCode) => `${countryName(PHONE_COUNTRY_ISO[code], i18n?.language ?? "pt")} +${code}`;
  const chosen: Option = value.code ? { value: value.code, label: label(value.code) } : undefined;
  return (
    <View className="flex-row gap-2">
      <View className="w-40">
        <Select
          value={chosen}
          onValueChange={(opt) => opt && onChange({ ...value, code: opt.value as PhoneCountryCode })}
          disabled={disabled}
        >
          <SelectTrigger testID={`${testID}-code`} accessibilityLabel={t("messages.whatsapp.countryCode")}>
            <SelectValue placeholder={t("messages.whatsapp.noCode")} />
          </SelectTrigger>
          <SelectContent portalHost={portalHost}>
            {PHONE_COUNTRY_CODES.map((code) => (
              <SelectItem key={code} testID={`${testID}-code-option-${code}`} value={code} label={label(code)} />
            ))}
          </SelectContent>
        </Select>
      </View>
      <Input
        testID={numberTestID ?? `${testID}-number`}
        accessibilityLabel={numberAccessibilityLabel ?? t("messages.whatsapp.number")}
        keyboardType="phone-pad"
        textContentType="telephoneNumber"
        className="flex-1"
        value={value.number}
        editable={!disabled}
        onChangeText={(number) => onChange({ ...value, number })}
      />
    </View>
  );
}
