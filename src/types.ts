export interface BookingData {
  providerName?: string;
  providerId?: string;
  date?: string;
  time?: string;
  reason?: string;
  appointmentType?: string;
  appointmentId?: string;
}

export interface Doctor {
  id: string;
  name: string;
  specialty: string;
  justification: string;
}

export interface TimelineEvent {
  id: string;
  date: string;
  time?: string;
  title: string;
  description: string;
  status?: string;
  type: "medical" | "medication" | "appointment";
  providerId?: string;
  createdAt?: string;
  updatedAt?: string;
}
