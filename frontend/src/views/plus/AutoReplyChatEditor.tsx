// file: frontend/src/views/plus/AutoReplyChatEditor.tsx
import { User, Users } from "lucide-react";
import { type FormEvent, useState } from "react";
import { BidiText } from "../../components/RecipientPicker";
import {
  CodeText,
  ConfirmDialog,
  Dialog,
  DialogActions,
  Field,
  ListRow,
  Select,
  Textarea,
  Toggle,
  UserText,
} from "../../components/ui";
import { useI18n } from "../../context/I18nContext";
import { fill } from "../../utils/fill";
import type { RecipientParts } from "../../utils/recipientLabel";
import { KeywordsField, LimitField, TRIGGERS, useTriggerLabel } from "./AutoReplyFields";
import { isPhoneTitle } from "./plusUiLogic";
import { type AutoReplyChat, type AutoReplyTrigger, PLUS_LIMITS } from "./types";

function readInteger(raw: string): number {
  return Number.parseInt(raw, 10);
}

export function AutoReplyChatEditor({
  onClose,
  onSaved,
  chat,
  peer,
}: {
  onClose: () => void;
  onSaved: (chat: AutoReplyChat) => void;
  chat: AutoReplyChat;
  peer: RecipientParts;
}) {
  const { t } = useI18n();
  const triggerLabel = useTriggerLabel();
  const [enabled, setEnabled] = useState(chat.enabled);
  const [trigger, setTrigger] = useState<AutoReplyTrigger>(chat.trigger);
  const [keywords, setKeywords] = useState<string[]>(chat.keywords);
  const [instructions, setInstructions] = useState(chat.instructions);
  const [cooldown, setCooldown] = useState(String(chat.cooldownSeconds));
  const [perSender, setPerSender] = useState(String(chat.perSenderPerHour));
  const [perChat, setPerChat] = useState(String(chat.perChatPerHour));
  const [globalMemoryRead, setGlobalMemoryRead] = useState(chat.globalMemory?.read ?? false);
  const [confirmMemory, setConfirmMemory] = useState(false);
  const [cooldownError, setCooldownError] = useState<string | null>(null);
  const [perSenderError, setPerSenderError] = useState<string | null>(null);
  const [perChatError, setPerChatError] = useState<string | null>(null);

  const range = (min: number, max: number) => fill(t("plusAutoReplyRange"), { min, max });
  function submit(event: FormEvent) {
    event.preventDefault();
    const cooldownValue = readInteger(cooldown);
    const cooldownProblem =
      Number.isInteger(cooldownValue) &&
      cooldownValue >= PLUS_LIMITS.cooldownSeconds.min &&
      cooldownValue <= PLUS_LIMITS.cooldownSeconds.max
        ? null
        : range(PLUS_LIMITS.cooldownSeconds.min, PLUS_LIMITS.cooldownSeconds.max);
    const senderValue = readInteger(perSender);
    const senderProblem =
      Number.isInteger(senderValue) &&
      senderValue >= PLUS_LIMITS.perSenderPerHour.min &&
      senderValue <= PLUS_LIMITS.perSenderPerHour.max
        ? null
        : range(PLUS_LIMITS.perSenderPerHour.min, PLUS_LIMITS.perSenderPerHour.max);
    const chatValue = readInteger(perChat);
    const chatProblem =
      Number.isInteger(chatValue) &&
      chatValue >= PLUS_LIMITS.perChatPerHour.min &&
      chatValue <= PLUS_LIMITS.perChatPerHour.max
        ? null
        : range(PLUS_LIMITS.perChatPerHour.min, PLUS_LIMITS.perChatPerHour.max);

    setCooldownError(cooldownProblem);
    setPerSenderError(senderProblem);
    setPerChatError(chatProblem);
    if (cooldownProblem || senderProblem || chatProblem) return;

    onSaved({
      jid: chat.jid,
      enabled,
      trigger,
      keywords,
      instructions: instructions.trim(),
      cooldownSeconds: cooldownValue,
      perSenderPerHour: senderValue,
      perChatPerHour: chatValue,
      globalMemory: { read: globalMemoryRead },
    });
  }

  return (
    <>
      <Dialog
        isOpen
        onClose={onClose}
        title={t("plusAutoReplyEditChat")}
        variant="mobileFullscreen"
        maxWidth="36rem"
        footer={
          <DialogActions
            cancelLabel={t("cancel")}
            onCancel={onClose}
            confirmLabel={t("plusAutoReplyApply")}
            form="plus-auto-reply-chat"
          />
        }
      >
        <form
          id="plus-auto-reply-chat"
          className="flex flex-col gap-4"
          onSubmit={(event) => submit(event)}
        >
          <ListRow
            variant="raised"
            leading={
              peer.kind === "group" ? (
                <Users size={16} className="text-brand-cyan" />
              ) : (
                <User size={16} className="text-ok" />
              )
            }
            title={
              isPhoneTitle(peer.title) ? (
                <CodeText>{peer.title}</CodeText>
              ) : (
                <UserText>{peer.title}</UserText>
              )
            }
            meta={peer.subtitle ? <BidiText text={peer.subtitle} /> : undefined}
          />
          <Toggle
            checked={enabled}
            label={t("plusAutoReplyChatOn")}
            onChange={(value) => setEnabled(value)}
          />
          <Field label={t("plusAutoReplyTrigger")} htmlFor="plus-chat-trigger">
            <Select
              id="plus-chat-trigger"
              value={trigger}
              onChange={(event) => setTrigger(event.target.value as AutoReplyTrigger)}
            >
              {TRIGGERS.map((value) => (
                <option key={value} value={value}>
                  {triggerLabel(value)}
                </option>
              ))}
            </Select>
          </Field>
          {trigger === "keywords" && (
            <KeywordsField id="plus-chat-keywords" value={keywords} onChange={setKeywords} />
          )}
          <Field
            label={t("plusAutoReplyInstructions")}
            htmlFor="plus-chat-instructions"
            description={fill(t("plusTextCount"), {
              n: instructions.length,
              max: PLUS_LIMITS.instructions,
            })}
          >
            <Textarea
              id="plus-chat-instructions"
              dir="auto"
              rows={3}
              maxLength={PLUS_LIMITS.instructions}
              value={instructions}
              onChange={(event) => setInstructions(event.target.value)}
            />
          </Field>
          <Toggle
            checked={globalMemoryRead}
            label={t("plusAutoReplyGlobalMemoryRead")}
            onChange={(checked) => {
              if (checked) {
                setConfirmMemory(true);
              } else {
                setGlobalMemoryRead(false);
              }
            }}
          />
          <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
            <LimitField
              id="plus-chat-cooldown"
              label={t("plusAutoReplyCooldown")}
              error={cooldownError}
              limits={PLUS_LIMITS.cooldownSeconds}
              value={cooldown}
              onChange={(raw) => {
                setCooldown(raw);
                setCooldownError(null);
              }}
            />
            <LimitField
              id="plus-chat-sender"
              label={t("plusAutoReplyPerSender")}
              error={perSenderError}
              limits={PLUS_LIMITS.perSenderPerHour}
              value={perSender}
              onChange={(raw) => {
                setPerSender(raw);
                setPerSenderError(null);
              }}
            />
            <LimitField
              id="plus-chat-per-chat"
              label={t("plusAutoReplyPerChat")}
              error={perChatError}
              limits={PLUS_LIMITS.perChatPerHour}
              value={perChat}
              onChange={(raw) => {
                setPerChat(raw);
                setPerChatError(null);
              }}
            />
          </div>
        </form>
      </Dialog>
      <ConfirmDialog
        isOpen={confirmMemory}
        onClose={() => setConfirmMemory(false)}
        onConfirm={() => {
          setGlobalMemoryRead(true);
          setConfirmMemory(false);
        }}
        title={t("plusAutoReplyGlobalMemoryConfirmTitle")}
        description={t("plusAutoReplyGlobalMemoryReadWarning")}
        confirmLabel={t("turnOn")}
        cancelLabel={t("cancel")}
        variant="primary"
      />
    </>
  );
}
