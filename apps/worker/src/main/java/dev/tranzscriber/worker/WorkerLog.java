package dev.tranzscriber.worker;

import org.jboss.logging.Logger;

/**
 * The only way this application logs about jobs.
 *
 * Every method takes ids, sizes, timings and fixed codes, never free text from a job, so
 * no audio, transcript, file name or decoder message can reach the log by accident.
 */
public final class WorkerLog {
    private static final Logger LOG = Logger.getLogger("worker");

    private WorkerLog() {}

    public static void started(String instance, String engine, String arch) {
        LOG.infof("worker_started instance=%s engine=%s arch=%s", instance, engine, arch);
    }

    public static void claimed(Job job) {
        LOG.infof("job_claimed job=%s epoch=%d bytes=%d", job.id(), job.epoch(), job.sourceBytes());
    }

    public static void finished(Job job, String outcome, double seconds, Integer audioSeconds) {
        LOG.infof("job_finished job=%s epoch=%d outcome=%s seconds=%.1f audio_seconds=%s",
                job.id(), job.epoch(), outcome, seconds, audioSeconds == null ? "unknown" : audioSeconds.toString());
    }

    public static void event(String name) {
        LOG.info(name);
    }

    public static void event(String name, String jobId) {
        LOG.infof("%s job=%s", name, jobId);
    }

    /** For failures of the worker itself. Only the exception's class is logged, not its message. */
    public static void problem(String name, Throwable error) {
        LOG.warnf("%s error=%s", name, error.getClass().getSimpleName());
    }
}
