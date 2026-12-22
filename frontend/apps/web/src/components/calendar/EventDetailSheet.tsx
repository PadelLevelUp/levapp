import { useEffect, useState } from 'react';
import { format } from 'date-fns';
import { isHoldOccurrenceLocked, parseISODate } from '@levelup/config';
import { Calendar, Clock, Edit, Save, Trash2, X, Repeat } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import { useToast } from '@/hooks/use-toast';
import { dateFnsLocale } from '@/lib/dateLocale';
import type { CalendarEvent, CalendarBlockType } from '@/types';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { TimeSelect } from '@/components/ui/time-select';
import { Label } from '@/components/ui/label';
import { Switch } from '@/components/ui/switch';
import { Separator } from '@/components/ui/separator';
import {
  Sheet,
  SheetContent,
  SheetHeader,
  SheetTitle,
} from '@/components/ui/sheet';
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@/components/ui/select';
import { cn } from '@/lib/utils';
import { getCalendarBlock, editCalendarBlock, deleteCalendarBlock, previewCalendarBlock } from '@/api/calendar';
import { useBlockerSaveWarning } from '@/components/availability/BlockerWarningDialog';
import { useBlockerSaveFollowUp } from '@/components/availability/useBlockerSaveFollowUp';
import { ClassScopeDialog } from './ClassScopeDialog';
import type { ApplyScope } from './ClassScopeDialog';

const DAYS_OF_WEEK = [1, 2, 3, 4, 5, 6, 0]; // Monday first; the letters are availability.dayInitials.<value> (PAD-949)

interface Draft {
  type: CalendarBlockType;
  title: string;
  description: string;
  date: string;
  startTime: string;
  endTime: string;
  isRecurring: boolean;
  selectedDays: number[];
  endDate: string;
}

interface EventDetailSheetProps {
  event: CalendarEvent | null;
  open: boolean;
  onClose: () => void;
  onSaved: () => void;
  onDeleted: (event: CalendarEvent) => void;
}

export function EventDetailSheet({ event, open, onClose, onSaved, onDeleted }: EventDetailSheetProps) {
  const { t, i18n } = useTranslation();
  const BLOCK_TYPE_LABELS: Record<CalendarBlockType, string> = {
    personal: t('calendar.eventDetail.typePersonal'),
    break: t('calendar.eventDetail.typeBreak'),
    holiday: t('calendar.eventDetail.typeHoliday'),
    off_work: t('calendar.eventDetail.typeOffWork'),
  };
  const { toast } = useToast();
  // PAD-772 (calendar.student-blockers rules 19-21): a student's own blocker says how many classes it marked.
  const afterSave = useBlockerSaveFollowUp();
  // calendar.student-blockers rule 27: an edit of a student's own blocker warns before it marks classes.
  const warning = useBlockerSaveWarning();
  const [block, setBlock] = useState<any>(null);
  const [isEditing, setIsEditing] = useState(false);
  const [draft, setDraft] = useState<Draft | null>(null);
  const [saving, setSaving] = useState(false);
  const [scopeDialogOpen, setScopeDialogOpen] = useState(false);

  useEffect(() => {
    if (!event || event.type !== 'block') return;
    setBlock(null);
    setIsEditing(false);
    setDraft(null);
    // calendar.event-detail rule 31 (PAD-967): a read that answers after the sheet moved to another
    // block, or closed, is dropped; it never draws the earlier block on this one.
    let current = true;
    getCalendarBlock(event.originalId)
      .then((data) => {
        if (current) setBlock(data);
      })
      .catch(() => {});
    return () => {
      current = false;
    };
  }, [event]);

  if (!event || event.type !== 'block' || !block) return null;

  const startEdit = () => {
    setDraft({
      type: block.type,
      title: block.title ?? '',
      description: block.description ?? '',
      date: block.date ?? event.date,
      startTime: block.startTime ?? event.startTime,
      endTime: block.endTime ?? event.endTime,
      isRecurring: block.isRecurring ?? false,
      selectedDays: block.recurrenceRule?.daysOfWeek ?? [],
      endDate: block.recurrenceEnd ?? '',
    });
    setIsEditing(true);
  };

  const cancelEdit = () => {
    setIsEditing(false);
    setDraft(null);
  };

  const handleSave = async () => {
    if (!draft) return;
    // PAD-386 (D83): a recurring block keeps an end date — the server refuses a cleared
    // one (400 ["endDate"]) and this sheet says so before the request, as the create
    // sheet does. The way to drop the end is to make the block one-off.
    if (draft.isRecurring && (!draft.endDate || draft.selectedDays.length === 0)) {
      const missing = [
        draft.selectedDays.length === 0 && t('calendar.addEvent.fieldDays'),
        !draft.endDate && t('calendar.addEvent.fieldEndDate'),
      ].filter(Boolean).join(', ');
      toast({ variant: 'destructive', title: t('calendar.addEvent.missingFieldsTitle'),
        description: t('calendar.addEvent.missingFieldsDescription', { fields: missing }) });
      return;
    }
    setSaving(true);
    let updated: Awaited<ReturnType<typeof editCalendarBlock>>;
    try {
      const body = {
        type: draft.type,
        title: draft.title || null,
        description: draft.description || null,
        date: draft.date,
        startTime: draft.startTime,
        endTime: draft.endTime,
        isRecurring: draft.isRecurring,
        recurrenceRule: draft.isRecurring ? { frequency: 'weekly', daysOfWeek: draft.selectedDays } : null,
        endDate: draft.isRecurring ? draft.endDate || null : null,
      };
      const id = event.originalId;
      if (block?.blocksAutoInvitations === true) {
        const guarded = await warning.guard(() => previewCalendarBlock(id, body), () => editCalendarBlock(id, body), {
          kind: "change",
        });
        // "Não": nothing was sent; the sheet stays in edit mode with the student's changes.
        if (!guarded.saved) return;
        updated = guarded.result;
      } else {
        updated = await editCalendarBlock(id, body);
      }
      setBlock(updated);
      setIsEditing(false);
      setDraft(null);
      onSaved();
      toast({ title: t('calendar.eventDetail.eventUpdated') });
    } catch {
      toast({ variant: 'destructive', title: t('calendar.eventDetail.failedUpdateEvent') });
      return;
    } finally {
      setSaving(false);
    }
    afterSave(updated); // saved: what follows is said outside the try, and never says it was not
  };

  const handleDelete = () => {
    // PAD-372: a live class-request hold is deleted whole or not at all — the server
    // refuses "this one / this and following" on it, so the scope dialog is not offered.
    if (block?.isRecurring && !block?.requestHoldOf) {
      setScopeDialogOpen(true);
    } else {
      confirmDelete();
    }
  };

  const confirmDelete = async (scope?: ApplyScope) => {
    setScopeDialogOpen(false);
    try {
      await deleteCalendarBlock(
        event.originalId,
        scope ? { occDate: event.date, scope } : undefined
      );
      onDeleted(event);
      onClose();
      toast({ title: t('calendar.eventDetail.eventDeleted') });
    } catch (err) {
      toast({
        variant: 'destructive',
        title: t(isHoldOccurrenceLocked(err) ? 'calendar.eventDetail.holdOccurrenceLocked' : 'calendar.eventDetail.failedDeleteEvent'),
      });
    }
  };

  const toggleDay = (day: number) => {
    if (!draft) return;
    setDraft(d => d ? {
      ...d,
      selectedDays: d.selectedDays.includes(day)
        ? d.selectedDays.filter(x => x !== day)
        : [...d.selectedDays, day],
    } : d);
  };

  const active = draft ?? {
    type: block.type as CalendarBlockType,
    title: block.title ?? '',
    description: block.description ?? '',
    date: block.date ?? event.date,
    startTime: block.startTime ?? event.startTime,
    endTime: block.endTime ?? event.endTime,
    isRecurring: block.isRecurring ?? false,
    selectedDays: block.recurrenceRule?.daysOfWeek ?? [],
    endDate: block.recurrenceEnd ?? '',
  };

  const handleClose = () => {
    setIsEditing(false);
    setDraft(null);
    onClose();
  };

  return (
    <>
    {warning.dialog}
    {/* A personal event is not a class: the scope dialog takes the
        event-worded copy, not `calendar.scope`'s "Delete class". */}
    <ClassScopeDialog
      open={scopeDialogOpen}
      mode="delete"
      keyPrefix="calendar.eventScope"
      onClose={() => setScopeDialogOpen(false)}
      onConfirm={confirmDelete}
    />
    <Sheet open={open} onOpenChange={handleClose}>
      <SheetContent className="w-full sm:max-w-md overflow-y-auto">
        <SheetHeader>
          <SheetTitle>
            {active.title || BLOCK_TYPE_LABELS[active.type]}
          </SheetTitle>
        </SheetHeader>

        <div className="mt-6 space-y-6">
          {/* Type */}
          <div className="space-y-2">
            <Label>{t("calendar.eventDetail.type")}</Label>
            {isEditing ? (
              <Select value={active.type} onValueChange={(v) => setDraft(d => d ? { ...d, type: v as CalendarBlockType } : d)}>
                <SelectTrigger>
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value="personal">{t("calendar.eventDetail.typePersonal")}</SelectItem>
                  <SelectItem value="break">{t("calendar.eventDetail.typeBreak")}</SelectItem>
                  <SelectItem value="holiday">{t("calendar.eventDetail.typeHoliday")}</SelectItem>
                  <SelectItem value="off_work">{t("calendar.eventDetail.typeOffWork")}</SelectItem>
                </SelectContent>
              </Select>
            ) : (
              <p className="text-sm">{BLOCK_TYPE_LABELS[active.type]}</p>
            )}
          </div>

          {/* Title */}
          <div className="space-y-2">
            <Label>{t("calendar.eventDetail.title")}</Label>
            {isEditing ? (
              <Input
                placeholder={t("calendar.eventDetail.titlePlaceholder")}
                value={active.title}
                onChange={(e) => setDraft(d => d ? { ...d, title: e.target.value } : d)}
              />
            ) : (
              <p className="text-sm">{active.title || <span className="text-muted-foreground">—</span>}</p>
            )}
          </div>

          {/* Description */}
          <div className="space-y-2">
            <Label>{t("calendar.eventDetail.description")}</Label>
            {isEditing ? (
              <Input
                placeholder={t("calendar.eventDetail.descriptionPlaceholder")}
                value={active.description}
                onChange={(e) => setDraft(d => d ? { ...d, description: e.target.value } : d)}
              />
            ) : (
              <p className="text-sm">{active.description || <span className="text-muted-foreground">—</span>}</p>
            )}
          </div>

          <Separator />

          {/* Date & Time */}
          <div className="space-y-3 text-sm">
            <div className="flex items-center gap-3">
              <Calendar className="w-4 h-4 text-muted-foreground" />
              {isEditing ? (
                <Input
                  type="date"
                  value={active.date}
                  onChange={(e) => setDraft(d => d ? { ...d, date: e.target.value } : d)}
                />
              ) : (
                <span>{format(parseISODate(active.date), 'EEEE, MMMM d', { locale: dateFnsLocale(i18n.language) })}</span>
              )}
            </div>

            <div className="flex items-center gap-3">
              <Clock className="w-4 h-4 text-muted-foreground" />
              {isEditing ? (
                <div className="flex gap-2">
                  <TimeSelect data-testid="event-detail-start-time" aria-label={t("calendar.addEvent.startTime")} first="00:00" className="w-28" value={active.startTime} onChange={(startTime) => setDraft(d => d ? { ...d, startTime } : d)} />
                  <TimeSelect data-testid="event-detail-end-time" aria-label={t("calendar.addEvent.endTime")} first="00:00" last="23:59" className="w-28" value={active.endTime} onChange={(endTime) => setDraft(d => d ? { ...d, endTime } : d)} />
                </div>
              ) : (
                <span>{active.startTime} – {active.endTime}</span>
              )}
            </div>
          </div>

          {/* Recurring */}
          <div className="flex items-center justify-between">
            <div className="flex items-center gap-2">
              <Repeat className="w-4 h-4 text-muted-foreground" />
              <Label>{t("calendar.eventDetail.recurring")}</Label>
            </div>
            {isEditing ? (
              <Switch
                data-testid="event-detail-recurring-switch"
                checked={active.isRecurring}
                onCheckedChange={(v) => setDraft(d => d ? { ...d, isRecurring: v } : d)}
              />
            ) : (
              <span className="text-sm">{active.isRecurring ? t("calendar.eventDetail.yes") : t("calendar.eventDetail.no")}</span>
            )}
          </div>

          {isEditing && active.isRecurring && (
            <div className="space-y-4 p-4 rounded-lg bg-muted/50">
              <div className="space-y-2">
                <Label>{t("calendar.eventDetail.daysOfWeek")}</Label>
                <div className="flex gap-1 p-1 rounded-lg">
                  {DAYS_OF_WEEK.map((value) => (
                    <button
                      key={value}
                      aria-label={t(`availability.days.${value}`)}
                      data-testid={`event-detail-day-${value}`}
                      onClick={() => toggleDay(value)}
                      className={cn(
                        'w-9 h-9 rounded-full text-sm font-medium transition-colors',
                        active.selectedDays.includes(value) ? 'bg-primary text-primary-foreground' : 'bg-muted hover:bg-muted-foreground/10'
                      )}
                    >
                      {t(`availability.dayInitials.${value}`)}
                    </button>
                  ))}
                </div>
              </div>
              <div className="space-y-2">
                <Label>{t("calendar.eventDetail.endDate")}</Label>
                <Input
                  type="date"
                  value={active.endDate}
                  onChange={(e) => setDraft(d => d ? { ...d, endDate: e.target.value } : d)}
                />
              </div>
            </div>
          )}

          <Separator />

          {!isEditing ? (
            <div className="flex gap-2">
              <Button variant="outline" className="flex-1" data-testid="event-detail-edit" onClick={startEdit}>
                <Edit className="w-4 h-4 mr-2" />
                {t("common.edit")}
              </Button>
              <Button variant="outline" className="text-destructive" data-testid="event-detail-delete" onClick={handleDelete}>
                <Trash2 className="w-4 h-4" />
              </Button>
            </div>
          ) : (
            <div className="flex flex-col gap-2">
              {/* PAD-772 (calendar.student-blockers rule 26): a block the server marks classes for (the student's availability blocker,
                  `blocksAutoInvitations`: the flag the server reads, whatever `type` an edit left it) says what saving does. */}
              {block?.blocksAutoInvitations === true && (
                <p className="text-sm text-muted-foreground" data-testid="blocker-covered-notice">
                  {t('availability.covered.notice')}
                </p>
              )}
              <div className="flex gap-2">
                <Button variant="outline" className="flex-1" onClick={cancelEdit} disabled={saving}>
                  <X className="w-4 h-4 mr-2" />
                  {t("common.cancel")}
                </Button>
                <Button className="flex-1" data-testid="event-detail-save" onClick={handleSave} disabled={saving}>
                  <Save className="w-4 h-4 mr-2" />
                  {saving ? t("calendar.eventDetail.saving") : t("common.save")}
                </Button>
              </div>
            </div>
          )}
        </div>
      </SheetContent>
    </Sheet>
    </>
  );
}
