"use client";

import { useEffect, useState } from "react";
import {
  CalendarCheck,
  Clock,
  FileText,
  MessageCircle,
  Activity,
  Pill,
  Search,
  Sparkles,
  Upload,
  Video,
} from "lucide-react";
import Link from "next/link";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Badge } from "@/components/ui/badge";
import { toPlainExcerpt } from "@/lib/summary-excerpt";
import InformationOnlyNotice from "@/components/InformationOnlyNotice";
import FirstRunCard from "@/components/FirstRunCard";
import LabValue from "@/components/LabValue";
import type { DashboardPayload } from "@/lib/dashboard-data";

function formatProviderId(providerId: string) {
  return providerId
    .split("-")
    .map((part) => `${part.charAt(0).toUpperCase()}${part.slice(1)}`)
    .join(" ");
}

export default function DashboardView({
  data,
  firstName,
}: {
  data: DashboardPayload;
  firstName: string;
}) {
  const [billingSuccess, setBillingSuccess] = useState(false);
  const recentReportPreview = data.recentReports.slice(0, 3);

  useEffect(() => {
    const params = new URLSearchParams(window.location.search);
    if (params.get("billing") === "success") {
      setBillingSuccess(true);
    }
  }, []);

  return (
    <div className="flex-1">
      <header className="border-b bg-card px-6 py-4">
        <h1 className="text-xl font-semibold">Health Dashboard</h1>
        <p className="text-sm text-brand-muted">
          {firstName ? `Welcome back, ${firstName}.` : "Welcome back."} Here is your latest health
          activity.
        </p>
      </header>

      <main className="space-y-6 p-6">
        {billingSuccess && (
          <div
            className="flex flex-wrap items-center justify-between gap-3 rounded-md border border-brand-teal/40 bg-brand-mint px-4 py-3 text-sm text-brand-pine"
            role="status"
          >
            <span>
              <strong>Checkout completed.</strong> Your plan activates as soon as the Stripe webhook
              confirms payment. Refresh in a moment if your plan has not updated yet.
            </span>
            <Link className="font-semibold underline underline-offset-4" href="/dashboard/settings">
              View billing
            </Link>
          </div>
        )}
        {data?.plan === "free" &&
          data.reportQuota.limit !== null &&
          (data.reportQuota.used >= data.reportQuota.limit ? (
            <div
              className="flex flex-wrap items-center justify-between gap-3 rounded-md border border-rose-300 bg-rose-50 px-4 py-3 text-sm text-rose-950"
              role="alert"
            >
              <span>
                <strong>You have used all {data.reportQuota.limit} free report uploads</strong> for
                this month. Upgrade to keep uploading.
              </span>
              <Link
                className="rounded-md bg-rose-600 px-4 py-2 font-semibold text-white hover:bg-rose-700"
                href="/pricing"
              >
                Upgrade plan
              </Link>
            </div>
          ) : (
            <div className="flex flex-wrap items-center justify-between gap-3 border-l-4 border-brand-teal bg-brand-mint px-4 py-3 text-sm text-brand-pine">
              <span>
                <strong>
                  {data.reportQuota.used}/{data.reportQuota.limit}
                </strong>{" "}
                free report uploads used this month.
              </span>
              <Link className="font-semibold underline underline-offset-4" href="/pricing">
                Compare plans
              </Link>
            </div>
          ))}
        {data.metrics.totalReports === 0 && <FirstRunCard />}

        <Link
          href="/dashboard/chat"
          className="flex items-center gap-3 rounded-full border bg-card px-5 py-3.5 text-sm text-brand-muted shadow-sm transition-colors hover:border-brand-teal/50"
        >
          <Search className="h-4 w-4 shrink-0" />
          <span className="flex-1">Ask Medi anything about your reports…</span>
          <Sparkles className="h-4 w-4 shrink-0 text-brand-teal" />
        </Link>

        <div className="grid gap-4 md:grid-cols-3">
          <Card className="rounded-[28px] border-transparent bg-[#101b3f] text-white shadow-none">
            <CardHeader className="pb-2">
              <CardTitle className="text-sm font-medium text-white/70">Total Reports</CardTitle>
            </CardHeader>
            <CardContent>
              <p className="text-4xl font-bold">{data.metrics.totalReports}</p>
              <div className="mt-4 grid grid-cols-2 gap-4 border-t border-white/15 pt-4">
                <div>
                  <p className="text-[11px] font-semibold tracking-widest text-white/60">
                    THIS MONTH
                  </p>
                  <p className="mt-1 font-semibold">
                    {data.metrics.monthlyReports} upload
                    {data.metrics.monthlyReports === 1 ? "" : "s"}
                  </p>
                </div>
                <div>
                  <p className="text-[11px] font-semibold tracking-widest text-white/60">
                    OUT OF RANGE
                  </p>
                  <p className="mt-1 font-semibold">
                    {data.metrics.abnormalLabs} result{data.metrics.abnormalLabs === 1 ? "" : "s"}
                  </p>
                </div>
              </div>
            </CardContent>
          </Card>

          <Card>
            <CardHeader className="pb-2">
              <CardTitle className="text-sm font-medium text-brand-muted">
                Active Appointments
              </CardTitle>
            </CardHeader>
            <CardContent className="text-2xl font-semibold">
              {data.metrics.activeAppointments}
            </CardContent>
          </Card>

          <Card>
            <CardHeader className="pb-2">
              <CardTitle className="text-sm font-medium text-brand-muted">
                Completed Visits
              </CardTitle>
            </CardHeader>
            <CardContent className="text-2xl font-semibold">
              {data.metrics.completedAppointments}
            </CardContent>
          </Card>
        </div>

        <div className="grid grid-cols-2 gap-3 md:grid-cols-4">
          {[
            {
              label: "Upload",
              href: "/dashboard/upload",
              icon: Upload,
              tint: "bg-[#d7ece7] text-[#115e59]",
            },
            {
              label: "Reports",
              href: "/dashboard/reports",
              icon: FileText,
              tint: "bg-[#fdf3e3] text-[#b45309]",
            },
            {
              label: "Live",
              href: "/dashboard/voice",
              icon: Video,
              tint: "bg-[#efeafd] text-[#6d28d9]",
            },
            {
              label: "Ask chat",
              href: "/dashboard/chat",
              icon: MessageCircle,
              tint: "bg-[#e8f0fe] text-[#2563eb]",
            },
          ].map((tile) => (
            <Link
              key={tile.label}
              href={tile.href}
              className="flex flex-col items-start gap-3 rounded-[24px] border bg-card p-4 shadow-sm transition-colors hover:border-brand-teal/50"
            >
              <span
                className={`flex h-11 w-11 items-center justify-center rounded-2xl ${tile.tint}`}
              >
                <tile.icon className="h-5 w-5" />
              </span>
              <span className="text-sm font-semibold">{tile.label}</span>
            </Link>
          ))}
        </div>

        <div className="grid gap-6 lg:grid-cols-2">
          <Card>
            <CardHeader>
              <CardTitle className="flex items-center gap-2">
                <Activity className="h-5 w-5 text-rose-600" />
                Latest abnormal labs
              </CardTitle>
            </CardHeader>
            <CardContent className="space-y-3">
              {data.latestAbnormalLabs.length === 0 && (
                <p className="text-sm text-brand-muted">No high or low structured results yet.</p>
              )}
              {data?.latestAbnormalLabs.map((lab) => (
                <div
                  key={lab._id}
                  className="flex items-center justify-between border-b pb-3 text-sm last:border-0"
                >
                  <div>
                    <p className="font-medium">{lab.canonicalName}</p>
                    <p className="text-xs text-brand-muted">
                      {new Date(lab.date).toLocaleDateString("en-US", {
                        year: "numeric",
                        month: "short",
                        day: "numeric",
                        timeZone: "UTC",
                      })}
                    </p>
                  </div>
                  <Badge variant="destructive">
                    <LabValue
                      value={lab.value}
                      unit={lab.unit}
                      original={lab.original}
                      ucumUnit={lab.ucumUnit}
                      canonicalValue={lab.canonicalValue}
                      confidence={lab.confidence}
                    />{" "}
                    · {lab.flag}
                  </Badge>
                </div>
              ))}
              <Button asChild variant="outline" className="w-full">
                <Link href="/dashboard/trends">Open lab trends</Link>
              </Button>
              <InformationOnlyNotice />
            </CardContent>
          </Card>
          <Card>
            <CardHeader>
              <CardTitle className="flex items-center gap-2">
                <Pill className="h-5 w-5 text-brand-teal" />
                Medication list
              </CardTitle>
            </CardHeader>
            <CardContent className="space-y-4">
              <p className="text-3xl font-semibold">{data.activeMedicationCount}</p>
              <p className="text-sm text-brand-muted">
                Active medications extracted from reports or added manually.
              </p>
              <Button asChild variant="outline" className="w-full">
                <Link href="/dashboard/meds">Review medications</Link>
              </Button>
            </CardContent>
          </Card>
        </div>

        <div className="grid gap-6 lg:grid-cols-2">
          <Card>
            <CardHeader>
              <CardTitle className="flex items-center gap-2">
                <CalendarCheck className="h-5 w-5 text-brand-teal" />
                Upcoming Appointments
              </CardTitle>
            </CardHeader>
            <CardContent className="space-y-3">
              {data.upcomingAppointments.length === 0 && (
                <p className="text-sm text-brand-muted">No upcoming appointments scheduled.</p>
              )}

              {(data?.upcomingAppointments || []).map((appointment) => (
                <div key={appointment._id} className="rounded-md border p-3">
                  <p className="font-medium">{formatProviderId(appointment.providerId)}</p>
                  <div className="mt-1 flex items-center gap-2 text-sm text-brand-muted">
                    <Clock className="h-4 w-4" />
                    <span>
                      {(() => {
                        const isoDay = /^(\d{4})-(\d{2})-(\d{2})$/.exec(appointment.date);
                        const parsed = isoDay
                          ? new Date(
                              Date.UTC(Number(isoDay[1]), Number(isoDay[2]) - 1, Number(isoDay[3])),
                            )
                          : new Date(appointment.date);
                        return Number.isNaN(parsed.getTime())
                          ? appointment.date
                          : parsed.toLocaleDateString("en-US", {
                              year: "numeric",
                              month: "short",
                              day: "numeric",
                              timeZone: "UTC",
                            });
                      })()}
                      {appointment.time ? ` at ${appointment.time}` : ""}
                    </span>
                  </div>
                  <p className="mt-2 text-sm text-brand-ink-soft">{appointment.reason}</p>
                </div>
              ))}

              <Button asChild variant="outline" className="w-full">
                <Link href="/dashboard/appointments">View appointment timeline</Link>
              </Button>
            </CardContent>
          </Card>

          <Card>
            <CardHeader>
              <CardTitle className="flex items-center gap-2">
                <FileText className="h-5 w-5 text-brand-teal" />
                Recent Reports
              </CardTitle>
            </CardHeader>
            <CardContent className="space-y-3">
              {recentReportPreview.length === 0 && (
                <p className="text-sm text-brand-muted">No reports available yet.</p>
              )}

              {recentReportPreview.map((report, index) => (
                <div key={report._id} className="rounded-md border p-3">
                  <div className="flex items-center justify-between">
                    <p className="font-medium">Report {index + 1}</p>
                    <Badge variant="outline">
                      {new Date(report.reportDate ?? report.createdAt).toLocaleDateString("en-US", {
                        year: "numeric",
                        month: "short",
                        day: "numeric",
                        timeZone: "UTC",
                      })}
                    </Badge>
                  </div>
                  <p className="mt-2 line-clamp-2 text-sm text-brand-ink-soft">
                    {toPlainExcerpt(report.summary)}
                  </p>
                </div>
              ))}

              <Button asChild variant="outline" className="w-full">
                <Link href="/dashboard/reports">Open all reports</Link>
              </Button>
            </CardContent>
          </Card>
        </div>

        <div className="grid gap-4 sm:grid-cols-3">
          <Button asChild className="bg-brand-teal hover:bg-brand-teal">
            <Link href="/dashboard/upload">
              <Upload className="mr-2 h-4 w-4" />
              Upload Report
            </Link>
          </Button>
          <Button asChild variant="outline">
            <Link href="/dashboard/chat">
              <MessageCircle className="mr-2 h-4 w-4" />
              Ask AI Assistant
            </Link>
          </Button>
          <Button asChild variant="outline">
            <Link href="/dashboard/appointments">Schedule Appointment</Link>
          </Button>
        </div>
      </main>
    </div>
  );
}
