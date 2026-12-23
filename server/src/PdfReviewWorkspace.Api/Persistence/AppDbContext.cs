using System.Text.Json;
using Microsoft.AspNetCore.Identity;
using Microsoft.AspNetCore.Identity.EntityFrameworkCore;
using Microsoft.EntityFrameworkCore;
using Microsoft.EntityFrameworkCore.Metadata.Builders;
using Microsoft.EntityFrameworkCore.Storage.ValueConversion;
using PdfReviewWorkspace.Api.Auth;
using PdfReviewWorkspace.Api.Documents;
using PdfReviewWorkspace.Api.Infrastructure;
using PdfReviewWorkspace.Api.Review;
using PdfReviewWorkspace.Api.Sharing;

namespace PdfReviewWorkspace.Api.Persistence;

/// <summary>
/// The PostgreSQL schema. Rules that must hold whatever the application does (one membership per
/// user, one owner per document, one effect per operation ID) are constraints here, not just code.
/// </summary>
public sealed class AppDbContext(DbContextOptions<AppDbContext> options) : IdentityUserContext<AppUser, Guid>(options)
{
    public DbSet<UserSession> UserSessions => Set<UserSession>();

    public DbSet<Document> Documents => Set<Document>();

    public DbSet<DocumentMember> DocumentMembers => Set<DocumentMember>();

    public DbSet<Invitation> Invitations => Set<Invitation>();

    public DbSet<Annotation> Annotations => Set<Annotation>();

    public DbSet<Reply> Replies => Set<Reply>();

    public DbSet<ChangeRecord> Changes => Set<ChangeRecord>();

    public DbSet<OperationReceipt> OperationReceipts => Set<OperationReceipt>();

    protected override void ConfigureConventions(ModelConfigurationBuilder configurationBuilder)
    {
        base.ConfigureConventions(configurationBuilder);
        StoreAsText<DocumentRole>(configurationBuilder);
        StoreAsText<AnnotationKind>(configurationBuilder);
        StoreAsText<AnnotationColor>(configurationBuilder);
        StoreAsText<EntityType>(configurationBuilder);
        StoreAsText<OperationStatus>(configurationBuilder);
        StoreAsText<ResultCode>(configurationBuilder);
    }

    protected override void OnModelCreating(ModelBuilder builder)
    {
        base.OnModelCreating(builder);
        ConfigureAccounts(builder);
        ConfigureDocument(builder.Entity<Document>());
        ConfigureMember(builder.Entity<DocumentMember>());
        ConfigureInvitation(builder.Entity<Invitation>());
        ConfigureAnnotation(builder.Entity<Annotation>());
        ConfigureReply(builder.Entity<Reply>());
        ConfigureChange(builder.Entity<ChangeRecord>());
        ConfigureReceipt(builder.Entity<OperationReceipt>());
        SnakeCaseNames.Apply(builder);
    }

    private static void StoreAsText<TEnum>(ModelConfigurationBuilder builder)
        where TEnum : struct, Enum =>
        builder.Properties<TEnum>().HaveConversion<EnumTextConverter<TEnum>>().HaveMaxLength(32);

    private static void ConfigureAccounts(ModelBuilder builder)
    {
        builder.Entity<AppUser>(user =>
        {
            user.ToTable("users");
            user.Property(u => u.UserName).HasMaxLength(CredentialRules.MaxUsernameLength).IsRequired();
            user.Property(u => u.NormalizedUserName).HasMaxLength(CredentialRules.MaxUsernameLength).IsRequired();
            user.Property(u => u.DisplayName).HasMaxLength(CredentialRules.MaxDisplayNameLength);
            user.Property(u => u.PasswordHash).IsRequired();

            user.HasIndex(u => u.NormalizedUserName).IsUnique().HasDatabaseName("ix_users_normalized_user_name");

            // Accounts have no e-mail address, phone number or second factor, so there are no columns for them.
            user.Metadata.RemoveIndex(user.HasIndex(u => u.NormalizedEmail).Metadata);
            user.Ignore(u => u.Email);
            user.Ignore(u => u.NormalizedEmail);
            user.Ignore(u => u.EmailConfirmed);
            user.Ignore(u => u.PhoneNumber);
            user.Ignore(u => u.PhoneNumberConfirmed);
            user.Ignore(u => u.TwoFactorEnabled);
        });
        builder.Entity<UserSession>(session =>
        {
            session.ToTable("user_sessions");
            session.Property(s => s.Id).ValueGeneratedNever();
            session.HasOne<AppUser>().WithMany().HasForeignKey(s => s.UserId).OnDelete(DeleteBehavior.Cascade);
        });
        builder.Entity<IdentityUserClaim<Guid>>().ToTable("user_claims");
        builder.Entity<IdentityUserLogin<Guid>>().ToTable("user_logins");
        builder.Entity<IdentityUserToken<Guid>>().ToTable("user_tokens");
    }

    private static void ConfigureDocument(EntityTypeBuilder<Document> document)
    {
        document.ToTable("documents", table =>
        {
            table.HasCheckConstraint("ck_documents_size_bytes", "size_bytes > 0");
            table.HasCheckConstraint("ck_documents_page_boxes", "page_count > 0 AND cardinality(page_boxes) = page_count * 4");
            table.HasCheckConstraint("ck_documents_sha256", "sha256 ~ '^[0-9a-f]{64}$'");
            table.HasCheckConstraint("ck_documents_latest_sequence", "latest_sequence >= 0");
        });
        document.Property(d => d.Id).ValueGeneratedNever();
        document.Property(d => d.Title).HasMaxLength(DocumentNames.MaxTitleLength);
        document.Property(d => d.OriginalName).HasMaxLength(DocumentNames.MaxOriginalNameLength);
        document.Property(d => d.Sha256).HasMaxLength(64);
        document.HasIndex(d => new { d.OwnerId, d.PublishKey }).IsUnique();
        document.HasOne<AppUser>().WithMany().HasForeignKey(d => d.OwnerId).OnDelete(DeleteBehavior.Restrict);
    }

    private static void ConfigureMember(EntityTypeBuilder<DocumentMember> member)
    {
        member.ToTable("document_members", table => table.HasCheckConstraint("ck_document_members_role", "role IN ('owner', 'reviewer', 'viewer')"));
        member.HasKey(m => new { m.DocumentId, m.UserId });
        member.HasIndex(m => m.UserId);
        member.HasIndex(m => m.DocumentId).IsUnique().HasFilter("role = 'owner'").HasDatabaseName("ix_document_members_single_owner");
        member.HasOne<Document>().WithMany().HasForeignKey(m => m.DocumentId).OnDelete(DeleteBehavior.Cascade);
        member.HasOne<AppUser>().WithMany().HasForeignKey(m => m.UserId).OnDelete(DeleteBehavior.Restrict);
    }

    private static void ConfigureInvitation(EntityTypeBuilder<Invitation> invitation)
    {
        invitation.ToTable("invitations", table =>
        {
            table.HasCheckConstraint("ck_invitations_role", "role IN ('reviewer', 'viewer')");
            table.HasCheckConstraint("ck_invitations_accepted", "(accepted_at IS NULL) = (accepted_by_id IS NULL)");
            table.HasCheckConstraint("ck_invitations_outcome", "accepted_at IS NULL OR revoked_at IS NULL");
        });
        invitation.Property(i => i.Id).ValueGeneratedNever();
        invitation.HasIndex(i => i.TokenHash).IsUnique();
        invitation.HasIndex(i => i.DocumentId);
        invitation.HasOne<Document>().WithMany().HasForeignKey(i => i.DocumentId).OnDelete(DeleteBehavior.Cascade);
        invitation.HasOne<AppUser>().WithMany().HasForeignKey(i => i.AcceptedById).OnDelete(DeleteBehavior.Restrict);
    }

    private static void ConfigureAnnotation(EntityTypeBuilder<Annotation> annotation)
    {
        annotation.ToTable("annotations", table =>
        {
            table.HasCheckConstraint("ck_annotations_kind", "kind IN ('highlight', 'area', 'note')");
            table.HasCheckConstraint("ck_annotations_page_index", "page_index >= 0");
            table.HasCheckConstraint("ck_annotations_revision", "revision >= 1");
            table.HasCheckConstraint("ck_annotations_tombstone", "NOT deleted OR (body = '' AND quote IS NULL)");
        });
        annotation.HasKey(a => new { a.DocumentId, a.Id });
        annotation.Property(a => a.Geometry).HasColumnType("jsonb").HasConversion(
            geometry => JsonSerializer.Serialize(geometry, ApiJson.Options),
            json => JsonSerializer.Deserialize<AnnotationGeometry>(json, ApiJson.Options)!);
        annotation.Property(a => a.Body).HasMaxLength(OperationParser.MaxBodyLength);
        annotation.Property(a => a.Quote).HasMaxLength(OperationParser.MaxQuoteLength);
        // Serves the thread counts in the document list without reading the marks themselves.
        annotation.HasIndex(a => new { a.DocumentId, a.Resolved }).HasFilter("NOT deleted").HasDatabaseName("ix_annotations_live");
        annotation.HasOne<Document>().WithMany().HasForeignKey(a => a.DocumentId).OnDelete(DeleteBehavior.Cascade);
        annotation.HasOne<AppUser>().WithMany().HasForeignKey(a => a.AuthorId).OnDelete(DeleteBehavior.Restrict);
    }

    private static void ConfigureReply(EntityTypeBuilder<Reply> reply)
    {
        reply.ToTable("replies", table =>
        {
            table.HasCheckConstraint("ck_replies_revision", "revision >= 1");
            table.HasCheckConstraint("ck_replies_tombstone", "NOT deleted OR body = ''");
        });
        reply.HasKey(r => new { r.DocumentId, r.Id });
        reply.Property(r => r.Body).HasMaxLength(OperationParser.MaxBodyLength);
        // The document is part of the key, so a reply can only belong to a mark in the same document.
        reply.HasOne<Annotation>().WithMany().HasForeignKey(r => new { r.DocumentId, r.AnnotationId }).OnDelete(DeleteBehavior.Cascade);
        reply.HasOne<AppUser>().WithMany().HasForeignKey(r => r.AuthorId).OnDelete(DeleteBehavior.Restrict);
    }

    private static void ConfigureChange(EntityTypeBuilder<ChangeRecord> change)
    {
        change.ToTable("changes", table => table.HasCheckConstraint("ck_changes_sequence", "sequence >= 1"));
        change.HasKey(c => new { c.DocumentId, c.Sequence });
        change.Property(c => c.State).HasColumnType("jsonb");
        change.HasIndex(c => new { c.DocumentId, c.OpId }).IsUnique();
        change.HasIndex(c => new { c.DocumentId, c.EntityType, c.EntityId });
        change.HasOne<Document>().WithMany().HasForeignKey(c => c.DocumentId).OnDelete(DeleteBehavior.Cascade);
    }

    private static void ConfigureReceipt(EntityTypeBuilder<OperationReceipt> receipt)
    {
        receipt.ToTable("operation_receipts", table =>
            table.HasCheckConstraint("ck_operation_receipts_outcome", "(status = 'accepted') = (sequence IS NOT NULL AND revision IS NOT NULL AND code IS NULL)"));
        receipt.HasKey(r => new { r.DocumentId, r.OpId });
        receipt.Property(r => r.Message).HasMaxLength(300);
        receipt.HasOne<Document>().WithMany().HasForeignKey(r => r.DocumentId).OnDelete(DeleteBehavior.Cascade);
        receipt.HasOne<AppUser>().WithMany().HasForeignKey(r => r.ActorId).OnDelete(DeleteBehavior.Restrict);
    }

    /// <summary>Stores enum values under the names the API uses, which keeps rows readable and safe from renumbering.</summary>
    private sealed class EnumTextConverter<TEnum>() : ValueConverter<TEnum, string>(
        value => JsonNamingPolicy.SnakeCaseLower.ConvertName(value.ToString()),
        text => Enum.Parse<TEnum>(text.Replace("_", ""), true))
        where TEnum : struct, Enum;
}
