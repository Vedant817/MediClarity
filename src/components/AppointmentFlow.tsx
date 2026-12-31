"use client";
import { useSessionIdentity } from "@/components/SessionIdentity";
import { useActionState, useEffect, useRef, useState } from "react";
import { useFormStatus } from "react-dom";
import { toast } from "sonner";
import { appointmentTypes } from "@/lib/data";
import { appointmentDateInTimeZone, formatSlotTimeLabel } from "@/lib/appointment-slot";
import { createAppointment } from "@/actions/appointment";
import { useAppointmentStore } from "@/store/appointment";
import { NativeSelect } from "@/components/ui/native-select";

type Provider = {
  id: string;
  name: string;
  specialty: string;
};

function formatAppointmentDate(iso: string): string {
  const [year, month, day] = iso.split("-").map(Number);
  if (!year || !month || !day) return iso || "Not selected";
  return new Date(year, month - 1, day).toLocaleDateString("en-IN", {
    weekday: "short",
    day: "numeric",
    month: "short",
    year: "numeric",
  });
}

export default function EnhancedAppointmentFlow({ providers }: { providers: Provider[] }) {
  const { user } = useSessionIdentity();
  const [state, formAction] = useActionState(createAppointment, null);
  const {
    activeStep,
    selectedType,
    selectedDate,
    selectedTime,
    selectedProvider,
    setActiveStep,
    setSelectedType,
    setSelectedDate,
    setSelectedTime,
    setSelectedProvider,
    reset,
  } = useAppointmentStore();
  const [availableTimes, setAvailableTimes] = useState<Array<{ value: string; label: string }>>([]);
  const [bookedNotice, setBookedNotice] = useState(false);
  const [availabilityLoading, setAvailabilityLoading] = useState(false);
  // Availability "seek" resolves a fully-booked requested day to the next
  // open day. The date box updates, but without copy the user books a
  // different day than the one they picked (live-QA find 2026-12-29,
  // F-SU-55: picked 2026-12-30, silently booked 2026-12-31).
  const [dateShiftNotice, setDateShiftNotice] = useState<string | null>(null);
  const shiftedToDateRef = useRef<string | null>(null);
  // Controlled so the Confirm-step recap can show the reason as typed.
  const [reason, setReason] = useState("");

  useEffect(() => {
    if (!selectedProvider || !selectedDate) {
      setAvailableTimes([]);
      return;
    }
    if (shiftedToDateRef.current === selectedDate) {
      shiftedToDateRef.current = null;
      return;
    }
    const controller = new AbortController();
    setAvailabilityLoading(true);
    setSelectedTime("");
    fetch(
      `/api/availability?providerId=${encodeURIComponent(selectedProvider)}&date=${encodeURIComponent(selectedDate)}&seek=1`,
      { signal: controller.signal },
    )
      .then(async (response) => {
        if (!response.ok) throw new Error("Availability could not be loaded");
        return response.json() as Promise<{
          date?: string;
          availability: Record<
            string,
            { timeSlots: Array<{ time: string; label: string; available: boolean }> }
          >;
        }>;
      })
      .then((data) => {
        const resolvedDate = data.date && data.date !== selectedDate ? data.date : selectedDate;
        if (data.date && data.date !== selectedDate) {
          shiftedToDateRef.current = data.date;
          setSelectedDate(data.date);
          const pretty = (iso: string) => {
            const [y, m, d] = iso.split("-").map(Number);
            return new Date(y, (m ?? 1) - 1, d ?? 1).toLocaleDateString("en-IN", {
              day: "numeric",
              month: "short",
            });
          };
          setDateShiftNotice(
            `No slots on ${pretty(selectedDate)} — showing ${pretty(data.date)}, the next day this doctor is available. Change the date to search from another day.`,
          );
        }
        setAvailableTimes(
          (data.availability[resolvedDate]?.timeSlots ?? [])
            .filter((slot) => slot.available)
            .map((slot) => ({ value: slot.time, label: slot.label })),
        );
      })
      .catch((error: Error) => {
        if (error.name !== "AbortError") {
          setAvailableTimes([]);
          toast.error(error.message);
        }
      })
      .finally(() => setAvailabilityLoading(false));
    return () => controller.abort();
  }, [selectedDate, selectedProvider, setSelectedTime, setSelectedDate]);

  useEffect(() => {
    if (state?.success) {
      toast.success("Appointment scheduled successfully!");
      // Persistent inline confirmation (wave-1 strong QA W19): the toast
      // alone was easy to miss as the wizard reset to step 1.
      setBookedNotice(true);
      reset();
      setReason("");
    } else if (state?.error) {
      toast.error(state.error);
    }
  }, [state, reset]);

  const selectedTypeLabel =
    appointmentTypes.find((type) => type.id === selectedType)?.name ?? "Not selected";
  const selectedProviderDetails = providers.find((provider) => provider.id === selectedProvider);
  const selectedTimeLabel =
    availableTimes.find((slot) => slot.value === selectedTime)?.label ??
    (selectedTime ? formatSlotTimeLabel(selectedTime) : "Not selected");

  const steps = [
    {
      title: "Appointment Type",
      content: (
        <div className="grid grid-cols-1 md:grid-cols-3 gap-4">
          {appointmentTypes.map((type) => (
            <button
              key={type.id}
              type="button"
              aria-pressed={selectedType === type.id}
              className={`border rounded-lg p-4 text-left cursor-pointer ${
                selectedType === type.id ? "border-brand-teal bg-brand-mint" : ""
              }`}
              onClick={() => {
                setSelectedType(type.id);
                setBookedNotice(false);
              }}
            >
              <h3 className="font-semibold">{type.name}</h3>
              <p className="text-sm text-brand-muted">{type.description}</p>
            </button>
          ))}
        </div>
      ),
    },
    {
      title: "Date & Time",
      content: (
        <div className="space-y-4">
          <div>
            <label className="block text-sm font-medium mb-1">Date</label>
            <input
              type="date"
              className="w-full border rounded p-2"
              value={selectedDate}
              onChange={(e) => {
                setSelectedDate(e.target.value);
                setDateShiftNotice(null);
                setBookedNotice(false);
              }}
              min={appointmentDateInTimeZone()}
            />
            {dateShiftNotice ? (
              <p className="mt-1 text-sm text-amber-700" role="status">
                {dateShiftNotice}
              </p>
            ) : null}
          </div>
          <div>
            <label className="block text-sm font-medium mb-1">Physician</label>
            <NativeSelect
              value={selectedProvider || ""}
              onValueChange={(value) => {
                setSelectedProvider(value);
                setDateShiftNotice(null);
                setBookedNotice(false);
              }}
              ariaLabel="Physician"
              className="w-full"
              placeholder="Select a physician"
              options={providers.map((provider) => ({
                value: provider.id,
                label: provider.name + " — " + provider.specialty,
              }))}
            />
          </div>
          <div>
            <label className="block text-sm font-medium mb-1">Available time</label>
            <NativeSelect
              value={selectedTime || ""}
              onValueChange={setSelectedTime}
              disabled={!selectedProvider || !selectedDate || availabilityLoading}
              ariaLabel="Available time"
              className="w-full"
              placeholder={
                availabilityLoading
                  ? "Loading availability…"
                  : availableTimes.length
                    ? "Select a time"
                    : selectedProvider && selectedDate
                      ? "No slots on this date — try another day"
                      : "No configured slots"
              }
              options={availableTimes.map((slot) => ({
                value: slot.value,
                label: slot.label,
              }))}
            />
          </div>
        </div>
      ),
    },
    {
      title: "Confirm",
      content: (
        <div>
          <form action={formAction}>
            <input type="hidden" name="appointmentType" value={selectedType} />
            <input type="hidden" name="providerId" value={selectedProvider} />
            <input type="hidden" name="date" value={selectedDate} />
            <input type="hidden" name="time" value={selectedTime} />
            <div className="space-y-4">
              <div
                className="rounded-lg border bg-brand-paper p-4"
                aria-label="Appointment summary"
              >
                <h3 className="mb-2 text-sm font-semibold">Appointment summary</h3>
                <dl className="grid grid-cols-1 gap-2 text-sm sm:grid-cols-2">
                  <div>
                    <dt className="text-brand-muted">Appointment type</dt>
                    <dd className="font-medium">{selectedTypeLabel}</dd>
                  </div>
                  <div>
                    <dt className="text-brand-muted">Physician</dt>
                    <dd className="font-medium">
                      {selectedProviderDetails
                        ? `${selectedProviderDetails.name} — ${selectedProviderDetails.specialty}`
                        : "Not selected"}
                    </dd>
                  </div>
                  <div>
                    <dt className="text-brand-muted">Date</dt>
                    <dd className="font-medium">{formatAppointmentDate(selectedDate)}</dd>
                  </div>
                  <div>
                    <dt className="text-brand-muted">Time</dt>
                    <dd className="font-medium">{selectedTimeLabel}</dd>
                  </div>
                  <div className="sm:col-span-2">
                    <dt className="text-brand-muted">Reason for visit</dt>
                    <dd className="whitespace-pre-wrap break-words font-medium">
                      {reason.trim() || "Not provided yet — enter it below"}
                    </dd>
                  </div>
                </dl>
              </div>
              <div>
                <label className="block text-sm font-medium mb-1">Reason for visit</label>
                <textarea
                  name="reason"
                  value={reason}
                  onChange={(event) => setReason(event.target.value)}
                  className="w-full border rounded p-2"
                  required
                  minLength={10}
                  maxLength={1000}
                  rows={4}
                  placeholder="Briefly describe the reason for your visit (at least 10 characters)"
                />
              </div>
              <p className="text-sm text-brand-muted">
                Follow only preparation instructions supplied directly by the selected provider.
              </p>
              <SubmitButton />
            </div>
          </form>
        </div>
      ),
    },
  ];

  const handleNext = () => {
    if (activeStep === 0 && !selectedType) {
      toast.error("Please select an appointment type");
      return;
    }
    if (activeStep === 1 && (!selectedDate || !selectedTime || !selectedProvider)) {
      toast.error("Please select date, time and provider");
      return;
    }
    setActiveStep(Math.min(activeStep + 1, steps.length - 1));
  };

  const handleBack = () => {
    setActiveStep(Math.max(activeStep - 1, 0));
  };

  if (!user) {
    return <div>Loading...</div>;
  }

  return (
    <div className="max-w-3xl mx-auto">
      <div className="mb-8">
        <ol className="flex flex-wrap items-center gap-y-2 w-full">
          {steps.map((step, index) => (
            <li
              key={index}
              className={`flex items-center ${index !== steps.length - 1 ? "w-full" : ""}`}
            >
              <div
                className={`flex items-center justify-center w-8 h-8 rounded-full 
                                ${activeStep >= index ? "bg-primary text-primary-foreground" : "bg-brand-line"}`}
              >
                {index + 1}
              </div>
              <div
                className={`ml-2 text-sm font-medium ${activeStep >= index ? "text-brand-teal" : "text-brand-muted"}`}
              >
                {step.title}
              </div>
              {index !== steps.length - 1 && (
                <div
                  className={`flex-1 h-0.5 mx-4 ${activeStep > index ? "bg-blue-600" : "bg-brand-line"}`}
                ></div>
              )}
            </li>
          ))}
        </ol>
      </div>
      <div className="mt-8 p-6 border rounded-lg">
        {bookedNotice ? (
          <p
            role="status"
            className="mb-4 rounded-md border border-brand-line bg-brand-mint px-4 py-3 text-sm text-brand-pine"
          >
            Appointment booked — you can see it under the Timeline tab. Use this form to book
            another one if needed.
          </p>
        ) : null}
        {steps[activeStep].content}

        <div className="mt-6 flex justify-between">
          <button
            type="button"
            onClick={handleBack}
            disabled={activeStep === 0}
            className="px-4 py-2 border rounded text-brand-muted disabled:opacity-50 cursor-pointer"
          >
            Back
          </button>

          {activeStep < steps.length - 1 && (
            <button
              type="button"
              onClick={handleNext}
              className="bg-primary text-primary-foreground px-5 py-2.5 rounded-full hover:bg-brand-teal-deep cursor-pointer"
            >
              Next
            </button>
          )}
        </div>
      </div>
    </div>
  );
}

function SubmitButton() {
  const { pending } = useFormStatus();
  return (
    <button
      type="submit"
      disabled={pending}
      className="bg-primary text-primary-foreground px-5 py-2.5 rounded-full hover:bg-brand-teal-deep disabled:opacity-50"
    >
      {pending ? "Scheduling..." : "Schedule Appointment"}
    </button>
  );
}
